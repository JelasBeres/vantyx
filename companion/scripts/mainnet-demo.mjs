// Deploys the public demo vault on Robinhood Chain and uses every function once, for the proof on vantyxvault.com/try.
// Keys come from data/mainnet/keys.json (git-ignored, never printed). Each step is saved to data/mainnet/demo.json,
// so a re-run continues where it stopped.
//   node scripts/mainnet-demo.mjs <cold-address>
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { createPublicClient, createWalletClient, http, parseAbi, getAddress, parseEther } from "viem";
import { privateKeyToAccount } from "viem/accounts";

const DIR = process.env.VANTYX_DEMO_DIR || new URL("../data/mainnet/", import.meta.url).pathname;
const K = JSON.parse(readFileSync(DIR + "keys.json", "utf8"));
const STATE = DIR + "demo.json";
const S = existsSync(STATE) ? JSON.parse(readFileSync(STATE, "utf8")) : { txs: [] };
const save = () => writeFileSync(STATE, JSON.stringify(S, null, 1), { mode: 0o600 });
const RPC = process.env.VANTYX_RPC || "https://rpc.mainnet.chain.robinhood.com";
const USDG = "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168";
const SIGNER = new URL("../../core/target/release/vantyx-dev", import.meta.url).pathname;
const HEIGHT = 10, LEN = 2048;
const chain = { id: 4663, name: "Robinhood Chain", nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 }, rpcUrls: { default: { http: [RPC] } } };
const pub = createPublicClient({ chain, transport: http(RPC) });
const W = (k) => createWalletClient({ account: privateKeyToAccount(k), chain, transport: http(RPC) });
const relayer = W(K.relayer.key), agent = W(K.agent.key), guardian = W(K.guardian.key);
const art = JSON.parse(readFileSync(new URL("../abi/VantyxVault.json", import.meta.url)));
const ERC20 = parseAbi(["function transfer(address,uint256) returns (bool)", "function balanceOf(address) view returns (uint256)"]);
const cold = getAddress((process.argv[2] || K.relayer.address).toLowerCase());
const log = (...a) => console.log(...a);

async function sent(what, hash) {
  const r = await pub.waitForTransactionReceipt({ hash });
  if (r.status !== "success") throw new Error(`${what} reverted: ${hash}`);
  S.txs.push({ what, hash }); save();
  log(`✓ ${what}  ${hash}`);
  return r;
}
const once = async (id, fn) => { if (S[id]) return; await fn(); S[id] = true; save(); };
const rd = (fn, args = []) => pub.readContract({ address: S.vault, abi: art.abi, functionName: fn, args });

async function owner(what, action) {
  const [mode, nonce, chainUsed, nextLeaf, epoch] = await Promise.all(["mode", "nonce", "chainUsed", "nextLeaf", "epoch"].map((f) => rd(f)));
  const b = JSON.parse(execFileSync(SIGNER, ["sign", K.demo_seed, String(mode), String(HEIGHT), String(LEN), S.vault, String(nonce), String(chainUsed), String(nextLeaf), String(epoch), JSON.stringify(action)]));
  if (b.mode === "fast") {
    // Robinhood Chain is an Arbitrum chain: block.number inside a contract is the L1 block (about 12 s), so the
    // reveal is accepted only after the next L1 block. Skip the commit if it is already on chain, then retry the reveal.
    const known = await rd("commitBlock", [b.commitment]);
    if (known === 0n) {
      const c = await relayer.writeContract({ address: S.vault, abi: art.abi, functionName: "commit", args: [b.commitment] });
      await pub.waitForTransactionReceipt({ hash: c });
      S.txs.push({ what: `${what}: commit (fast mode)`, hash: c }); save(); log(`✓ ${what}: commit ${c}`);
    }
    const args = { address: S.vault, abi: art.abi, functionName: "reveal", args: [b.kind, b.data, b.preimage], account: relayer.account };
    for (let i = 0; ; i++) {
      try { await pub.simulateContract(args); break; } catch (e) {
        if (i > 40 || !/NotCommitted/.test(e.message)) throw e;
        await new Promise((r) => setTimeout(r, 3000));
      }
    }
    return sent(`${what}: reveal (fast mode)`, await relayer.writeContract({ address: S.vault, abi: art.abi, functionName: "reveal", args: [b.kind, b.data, b.preimage] }));
  }
  return sent(`${what} (strict mode, Winternitz verified on chain)`, await relayer.writeContract({ address: S.vault, abi: art.abi, functionName: "execute", args: [b.kind, b.data, b.leaf, b.sig, b.path] }));
}

const g = JSON.parse(execFileSync(SIGNER, ["genesis", K.demo_seed, "0", String(HEIGHT), String(LEN)]));
if (!S.vault) {
  const hash = await relayer.deployContract({ abi: art.abi, bytecode: art.bytecode, args: [g.identity, 0, g.chain_head, LEN, g.wots_root, HEIGHT, relayer.account.address, guardian.account.address, cold] });
  const r = await sent("Deploy VantyxVault (fast mode, relayer, guardian and cold address fixed)", hash);
  S.vault = r.contractAddress; S.cold = cold; S.args = { identity: g.identity, chain_head: g.chain_head, wots_root: g.wots_root }; save();
}
log("vault", S.vault);
await once("fund", async () => {
  await sent("Fund the vault with 3 USDG", await relayer.writeContract({ address: USDG, abi: ERC20, functionName: "transfer", args: [S.vault, 3000000n] }));
  await sent("Gas for the agent key", await relayer.sendTransaction({ to: agent.account.address, value: parseEther("0.0002") }));
  await sent("Gas for the guardian key", await relayer.sendTransaction({ to: guardian.account.address, value: parseEther("0.0002") }));
});
const expiry = Math.floor(Date.now() / 1000) + 365 * 86400;
await once("allow", () => owner("Owner gives an agent 1 USDG/day, 2 USDG total", { kind: "set_allowance", agent: agent.account.address, token: USDG, daily_cap: "1000000", total_cap: "2000000", expiry, recipient: "0x0000000000000000000000000000000000000000" }));
await once("xfer1", () => owner("Owner sends 0.5 USDG", { kind: "transfer", token: USDG, to: cold, amount: "500000" }));
await once("pay", async () => sent("Agent pays a 0.25 USDG invoice (x402)", await agent.writeContract({ address: S.vault, abi: art.abi, functionName: "agentPay", args: [relayer.account.address, 250000n, "0x7838303220696e766f6963652023310000000000000000000000000000000000"] })));
await once("strict", () => owner("Owner switches to strict mode", { kind: "set_mode", mode: 1 }));
await once("xfer2", () => owner("Owner sends 0.25 USDG", { kind: "transfer", token: USDG, to: cold, amount: "250000" }));
await once("evac", async () => sent("Guardian evacuates everything to the cold address and cancels agents", await guardian.writeContract({ address: S.vault, abi: art.abi, functionName: "evacuate", args: [[USDG]] })));
log("vault USDG left", (await pub.readContract({ address: USDG, abi: ERC20, functionName: "balanceOf", args: [S.vault] })).toString());
log(JSON.stringify({ vault: S.vault, txs: S.txs }, null, 1));
