// Hosted Guardian on a fork of Robinhood Chain mainnet: pay for a plan, set rules with the payer's wallet signature,
// refuse rules from another wallet, and evacuate when a rule trips. Needs anvil and the demo keys in data/mainnet.
//   node test/hosted-fork.mjs
import { spawn, execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import assert from "node:assert/strict";
import { createPublicClient, createWalletClient, http, parseAbi, parseEther } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";

const FORK = "http://127.0.0.1:8551", API = "http://127.0.0.1:5896";
const USDG = "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168", PLANS = "0x3C4cF3E1bc45CD44E24C0Ca9F77Bf5e89b9804F7";
const ROOT = new URL("../../", import.meta.url).pathname;
const K = JSON.parse(readFileSync(ROOT + "companion/data/mainnet/keys.json", "utf8"));
const procs = []; process.on("exit", () => procs.forEach((p) => p.kill()));
const cast = (...a) => execFileSync("cast", [...a, "--rpc-url", FORK], { encoding: "utf8" }).trim();
const chain = { id: 4663, name: "fork", nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 }, rpcUrls: { default: { http: [FORK] } } };
const pub = createPublicClient({ chain, transport: http(FORK) });
const ERC20 = parseAbi(["function approve(address,uint256) returns (bool)", "function transfer(address,uint256) returns (bool)", "function balanceOf(address) view returns (uint256)"]);
const PL = parseAbi(["function subscribe(address,uint8,bool,uint256) returns (uint64)"]);
const art = JSON.parse(readFileSync(ROOT + "companion/abi/VantyxVault.json", "utf8"));

procs.push(spawn("anvil", ["--fork-url", "https://rpc.mainnet.chain.robinhood.com", "--port", "8551", "--block-time", "1", "--silent"]));
await sleep(8000);
// a fresh test vault whose guardian is the hosted key, funded with USDG from an existing holder on the fork
const holder = readFileSync("/tmp/vx-payer.txt", "utf8").trim();
cast("rpc", "anvil_impersonateAccount", holder); cast("rpc", "anvil_setBalance", holder, "0x8AC7230489E80000");
const payerKey = generatePrivateKey(), payer = privateKeyToAccount(payerKey);
const strangerKey = generatePrivateKey();
cast("send", USDG, "transfer(address,uint256)", payer.address, "100000000", "--from", holder, "--unlocked");
cast("send", payer.address, "--value", "1ether", "--from", holder, "--unlocked");
cast("send", K.hosted_guardian.address, "--value", "1ether", "--from", holder, "--unlocked");
const owner = createWalletClient({ account: payer, chain, transport: http(FORK) });
const g = JSON.parse(execFileSync(ROOT + "core/target/release/vantyx-dev", ["genesis", K.demo_seed, "0", "10", "2048"]));
const dh = await owner.deployContract({ abi: art.abi, bytecode: art.bytecode, args: [g.identity, 0, g.chain_head, 2048, g.wots_root, 10, payer.address, K.hosted_guardian.address, "0x000000000000000000000000000000000000c01d"] });
const vault = (await pub.waitForTransactionReceipt({ hash: dh })).contractAddress;
await pub.waitForTransactionReceipt({ hash: await owner.writeContract({ address: USDG, abi: ERC20, functionName: "transfer", args: [vault, 50000000n] }) });
console.log("test vault", vault);

// hosted companion against the fork
const env = { ...process.env, VANTYX_HOSTED: "1", VANTYX_RPC: FORK, VANTYX_GUARDIAN_KEY: K.hosted_guardian.key, PORT: "5896", VANTYX_POLL_MS: "1000", VANTYX_DATA: `/tmp/vantyx-hosted-${Date.now()}` };
procs.push(spawn("node", ["src/server.mjs"], { env, stdio: "inherit" }));
await sleep(2500);
const api = async (p, body) => { const r = await fetch(API + p, { method: body ? "POST" : "GET", headers: { "content-type": "application/json" }, body: body && JSON.stringify(body) }); return [r.status, await r.json()]; };
const { rulesMessage } = await import("../src/hosted.mjs");
const signRules = async (key, rules) => { const ts = Math.floor(Date.now() / 1000); const signature = await privateKeyToAccount(key).signMessage({ message: rulesMessage(vault, rules, ts) }); return { vault, ...rules, ts, signature }; };

let [st, s] = await api(`/api/hosted/${vault}`);
assert.equal(s.plan, 0); assert.equal(s.guardianIsHosted, true);
let [code, err] = await api("/api/hosted/rules", await signRules(payerKey, { maxSingle: "5000000" }));
assert.equal(code, 400); assert.match(err.error, /no active plan/);
console.log("✓ rules refused before paying");

await pub.waitForTransactionReceipt({ hash: await owner.writeContract({ address: USDG, abi: ERC20, functionName: "approve", args: [PLANS, 19000000n] }) });
await pub.waitForTransactionReceipt({ hash: await owner.writeContract({ address: PLANS, abi: PL, functionName: "subscribe", args: [vault, 1, false, 1n] }) });
[st, s] = await api(`/api/hosted/${vault}`); assert.equal(s.name, "Guardian Pro");
console.log("✓ paid 19 USDG, plan active");

[code, err] = await api("/api/hosted/rules", await signRules(strangerKey, { maxSingle: "5000000" }));
assert.equal(code, 400); assert.match(err.error, /paid for this vault/);
console.log("✓ a stranger's wallet cannot set rules");

[code, s] = await api("/api/hosted/rules", await signRules(payerKey, { maxSingle: "5000000" }));
assert.equal(code, 200); assert.equal(s.rules.maxSingle, "5000000");
console.log("✓ the paying wallet set: evacuate if one outflow is above 5 USDG");
await sleep(2500);

// an outflow of 10 USDG from the vault (simulated by impersonating the vault on the fork) trips the rule
cast("rpc", "anvil_impersonateAccount", vault); cast("rpc", "anvil_setBalance", vault, "0x8AC7230489E80000");
cast("send", USDG, "transfer(address,uint256)", "0x000000000000000000000000000000000000dEaD", "10000000", "--from", vault, "--unlocked");
let left = "";
for (let i = 0; i < 40; i++) { await sleep(1000); left = cast("call", USDG, "balanceOf(address)(uint256)", vault).split(" ")[0]; if (left === "0") break; }
assert.equal(left, "0", "vault evacuated");
console.log("✓ hosted guardian evacuated the rest to the owner's cold address:", cast("call", USDG, "balanceOf(address)(uint256)", "0x000000000000000000000000000000000000c01d").split(" ")[0]);
console.log("\nHOSTED FORK TEST PASSED");
process.exit(0);
