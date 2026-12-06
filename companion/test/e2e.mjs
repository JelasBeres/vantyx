// End-to-end on a local chain: anvil (chain id 4663) + MockUSDG + the companion + the Rust signer.
// Run: npm run e2e   (needs anvil and forge from Foundry, and ../core built with `cargo build --release`)
import { spawn, execFileSync } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import assert from "node:assert/strict";

const ROOT = new URL("../../", import.meta.url).pathname;
const SIGNER = ROOT + "core/target/release/vantyx-dev";
const SEED = "0x00000000000000000000000000000000000000000000000000000000000000e2"; // test-only seed
// anvil's public, well-known development accounts (they hold only local test ETH)
const K = ["0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80", "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d", "0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3faa6ad6f4b8d34a", "0x7c852118294e51e653712a81e05800f419141751be58f605c371e15141b007a6"];
const RPC = "http://127.0.0.1:8547", API = "http://127.0.0.1:5899";
const procs = [];
const run = (cmd, args, env = {}) => { const p = spawn(cmd, args, { env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "pipe"] }); procs.push(p); return p; };
const cleanup = () => procs.forEach((p) => p.kill());
process.on("exit", cleanup);

const api = async (path, body, method = body ? "POST" : "GET") => {
  const r = await fetch(API + path, { method, headers: { "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json();
  if (!r.ok && r.status !== 402) throw new Error(`${path}: ${j.error}`);
  return j;
};
const sign = (st, action) => JSON.parse(execFileSync(SIGNER, ["sign", SEED, String(st.mode), "10", "2048", st.vault, String(st.nonce), String(st.chain_used), String(st.next_leaf), String(st.epoch), JSON.stringify(action)], { env: { ...process.env, VANTYX_CHAIN_ID: "4663" } }));
const cast = (...a) => execFileSync("cast", [...a, "--rpc-url", RPC], { encoding: "utf8" }).trim();

run("anvil", ["--port", "8547", "--chain-id", "4663", "--block-time", "1", "--silent"]);
await sleep(1500);
const usdg = execFileSync("forge", ["create", "test/mocks/MockUSDG.sol:MockUSDG", "--rpc-url", RPC, "--private-key", K[0], "--broadcast"], { cwd: ROOT + "contracts", encoding: "utf8" }).match(/Deployed to: (0x[0-9a-fA-F]{40})/)[1];
const env = { PORT: "5899", VANTYX_RPC: RPC, VANTYX_CHAIN_ID: "4663", VANTYX_USDG: usdg, VANTYX_RELAYER_KEY: K[1], VANTYX_GUARDIAN_KEY: K[2], VANTYX_POLL_MS: "700", VANTYX_REQUIRE_PLAN: "0", VANTYX_DATA: `/tmp/vantyx-e2e-${Date.now()}` };
const comp = run("node", ["src/server.mjs"], env);
comp.stdout.on("data", (d) => process.stdout.write("  [companion] " + d));
comp.stderr.on("data", (d) => process.stdout.write("  [companion!] " + d));
await sleep(1500);
const cfg = await api("/api/config");
cast("send", cfg.guardian, "--value", "1ether", "--private-key", K[0]); // gas for the guardian
const guardianAddr = cfg.guardian, cold = "0x000000000000000000000000000000000000c01d", alice = "0x00000000000000000000000000000000000a11ce";

// 1. deploy from genesis (fast mode). The guardian and cold address are inside the genesis, signed by the vault with
//    ML-DSA-65 and SLH-DSA-128s; a changed cold address or a form field can't redirect them.
const genesis = JSON.parse(execFileSync(SIGNER, ["genesis", SEED, "0", "10", "2048", guardianAddr, cold], { env: { ...process.env, VANTYX_CHAIN_ID: "4663" } }));
await assert.rejects(api("/api/deploy", { genesis: { ...genesis, evacuate_to: alice } }), /statement|signature/);
const dep = await api("/api/deploy", { genesis, guardian: alice, evacuateTo: alice });
const vault = dep.vault;
assert.equal(dep.evacuateTo.toLowerCase(), cold.toLowerCase(), "the signed cold address wins over the request");
assert.equal(cast("call", vault, "evacuateTo()(address)").toLowerCase(), cold.toLowerCase());
console.log("✓ genesis signed with ML-DSA-65 + SLH-DSA-128s; a forged cold address is refused");
cast("send", usdg, "mint(address,uint256)", vault, "1000000000", "--private-key", K[0]);
console.log("vault", vault);

// 2. owner transfer in fast mode (ML-DSA identity is checked by the companion)
let st = await api(`/api/vault/${vault}`);
let r = await api("/api/submit", { bundle: sign(st, { kind: "transfer", token: usdg, to: alice, amount: "100000000" }) });
assert.equal(r.ok, true); assert.equal(r.identity.ok, true);
assert.equal(BigInt(cast("call", usdg, "balanceOf(address)(uint256)", alice).split(" ")[0]), 100000000n);
console.log("✓ fast-mode transfer relayed, ML-DSA identity verified");

// 3. tampered bundle: identity signature no longer matches
st = await api(`/api/vault/${vault}`);
const good = sign(st, { kind: "transfer", token: usdg, to: alice, amount: "1" });
await assert.rejects(api("/api/submit", { bundle: { ...good, action_hash: "0x" + "11".repeat(32) } }), /ML-DSA|hashes/);
console.log("✓ tampered bundle refused");

// 4. switch to strict mode, then submit a strict action; the bundle travels as animated-QR frames
r = await api("/api/submit", { bundle: good }); // nonce 1 is used by `good`
st = await api(`/api/vault/${vault}`);
r = await api("/api/submit", { bundle: sign(st, { kind: "set_mode", mode: 1 }) });
st = await api(`/api/vault/${vault}`);
assert.equal(st.mode, 1);
const { frames } = await import("../src/frames.mjs");
const strict = sign(st, { kind: "set_allowance", agent: "0x0000000000000000000000000000000000000000", token: usdg, daily_cap: "1", total_cap: "1", expiry: 1, recipient: "0x0000000000000000000000000000000000000000" });
// (above only to show frames work; the real allowance comes next)
assert.ok(frames(JSON.stringify(strict)).length > 3);

// 5. create an x402 agent, give it an allowance through a strict-mode action sent as frames
const ag = await api("/api/agents", { name: "api payer", kind: "x402", vault, maxPerInvoice: "500000" });
const exp = Math.floor(Date.now() / 1000) + 86400 * 30;
const allowance = sign(st, { kind: "set_allowance", agent: ag.address, token: usdg, daily_cap: "1000000", total_cap: "5000000", expiry: exp, recipient: "0x0000000000000000000000000000000000000000" });
r = await api("/api/submit", { frames: frames(JSON.stringify(allowance)).reverse() });
assert.equal(r.ok, true);
cast("send", ag.address, "--value", "0.1ether", "--private-key", K[0]); // the agent pays its own gas
const paid = await api(`/api/agents/${ag.id}/fetch`, { url: `${API}/demo/premium` });
assert.equal(paid.status, 200); assert.match(paid.body, /premium answer/);
console.log("✓ strict-mode allowance (sent as QR frames), x402 agent paid 0.25 USDG and got the API answer");

// 5b. key rotation: must carry an SLH-DSA-128s signature; afterwards the vault signs with epoch-1 keys
st = await api(`/api/vault/${vault}`);
const rot = JSON.parse(execFileSync(SIGNER, ["rotate", SEED, String(st.mode), "10", "2048", vault, String(st.nonce), String(st.chain_used), String(st.next_leaf), String(st.epoch)], { env: { ...process.env, VANTYX_CHAIN_ID: "4663" } }));
assert.ok(rot.slh_sig, "rotation carries SLH-DSA");
await assert.rejects(api("/api/submit", { bundle: { ...rot, slh_sig: undefined } }), /SLH-DSA/);
r = await api("/api/submit", { bundle: rot });
assert.equal(r.ok, true);
st = await api(`/api/vault/${vault}`);
assert.equal(st.epoch, 1);
r = await api("/api/submit", { bundle: sign(st, { kind: "transfer", token: usdg, to: alice, amount: "1000000" }) });
assert.equal(r.ok, true);
console.log("✓ key rotation verified with SLH-DSA-128s; the next action signed with the new epoch's keys");

// 6. guardian: watch with a 50 USDG single-outflow rule, then an owner transfer of 60 trips it
await api(`/api/guardian/${vault}`, { maxSingle: "50000000" });
await sleep(1500);
st = await api(`/api/vault/${vault}`);
await api("/api/submit", { bundle: sign(st, { kind: "transfer", token: usdg, to: alice, amount: "60000000" }) });
let left = "";
for (let i = 0; i < 20; i++) { await sleep(700); left = cast("call", usdg, "balanceOf(address)(uint256)", vault).split(" ")[0]; if (left === "0") break; }
assert.equal(left, "0", "vault emptied");
const coldBal = BigInt(cast("call", usdg, "balanceOf(address)(uint256)", cold).split(" ")[0]);
assert.ok(coldBal > 0n);
console.log(`✓ guardian evacuated ${coldBal} units to the owner's fixed cold address`);
const st2 = await api(`/api/vault/${vault}/sync`);
assert.ok(st2.frames[0].startsWith("VX1/1/"));
assert.equal(st2.encrypted, true, "the status is encrypted to the vault's ML-KEM-768 key");
const opened = JSON.parse(execFileSync(SIGNER, ["open-sync", SEED], { input: st2.frames.join("\n"), encoding: "utf8" }));
assert.deepEqual({ ...opened, vault: opened.vault.toLowerCase() }, { ...st2.view, vault: st2.view.vault.toLowerCase() });
assert.throws(() => execFileSync(SIGNER, ["open-sync", "0x" + "ab".repeat(32)], { input: st2.frames.join("\n"), stdio: "pipe" }), "another vault can't read it");
console.log("✓ sync status encrypted with ML-KEM-768; only this vault opens it:", opened);
console.log("\nE2E PASSED");
cleanup();
process.exit(0);
