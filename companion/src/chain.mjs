// Chain access: reading a vault, deploying one, and putting the offline vault's signed actions on chain.
import { readFileSync } from "node:fs";
import { createPublicClient, createWalletClient, defineChain, getAddress, http, keccak256, parseAbi } from "viem";

/// Accepts an address in any letter case (people paste lowercase), rejects anything else.
export const addr = (a) => getAddress(String(a).toLowerCase());
import { privateKeyToAccount } from "viem/accounts";
import { ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";
import { CONFIG } from "./config.mjs";

const art = JSON.parse(readFileSync(new URL("../abi/VantyxVault.json", import.meta.url)));
export const VAULT_ABI = art.abi;
export const ERC20 = parseAbi(["function balanceOf(address) view returns (uint256)", "function transfer(address,uint256) returns (bool)", "event Transfer(address indexed from, address indexed to, uint256 value)"]);

export const chain = defineChain({
  id: CONFIG.chainId,
  name: CONFIG.chainId === 4663 ? "Robinhood Chain" : `chain ${CONFIG.chainId}`,
  nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
  rpcUrls: { default: { http: [CONFIG.rpc] } },
});
export const pub = createPublicClient({ chain, transport: http(CONFIG.rpc) });

export function wallet(key) {
  if (!key) throw new Error("no key configured for this role");
  return createWalletClient({ account: privateKeyToAccount(key), chain, transport: http(CONFIG.rpc) });
}

const read = (vault, functionName, args = []) => pub.readContract({ address: vault, abi: VAULT_ABI, functionName, args });

/// The counters the offline vault needs to stay in step ("sync").
export async function vaultStatus(vault) {
  const [mode, nonce, chainUsed, nextLeaf, epoch, identity, guardian, evacuateTo, chainLen, wotsHeight] = await Promise.all(
    ["mode", "nonce", "chainUsed", "nextLeaf", "epoch", "identity", "guardian", "evacuateTo", "chainLen", "wotsHeight"].map((f) => read(vault, f)),
  );
  const usdg = await pub.readContract({ address: CONFIG.usdg, abi: ERC20, functionName: "balanceOf", args: [vault] });
  return {
    vault, mode: Number(mode), nonce: Number(nonce), chain_used: Number(chainUsed), next_leaf: Number(nextLeaf), epoch: Number(epoch),
    identity, guardian, evacuateTo, chainLeft: Number(chainLen) - Number(chainUsed), oneTimeKeysLeft: 2 ** Number(wotsHeight) - Number(nextLeaf),
    usdg: usdg.toString(),
  };
}

export async function remaining(vault, agent) {
  const [today, total] = await read(vault, "remaining", [agent]);
  return { today: today.toString(), total: total.toString() };
}

/// Deploys a vault from the genesis data the offline app shows (by QR) on creation.
export async function deployVault(g, { guardian, evacuateTo }) {
  const w = wallet(CONFIG.relayerKey);
  const hash = await w.deployContract({
    abi: VAULT_ABI,
    bytecode: art.bytecode,
    args: [g.identity, g.mode, g.chain_head, g.chain_len, g.wots_root, g.wots_height, w.account.address, addr(guardian || "0x0000000000000000000000000000000000000000"), addr(evacuateTo || "0x0000000000000000000000000000000000000000")],
  });
  const r = await pub.waitForTransactionReceipt({ hash });
  if (r.status !== "success") throw new Error("deployment failed");
  return { vault: r.contractAddress, tx: hash };
}

/// Checks the ML-DSA-65 identity signature in a signed bundle against the vault's registered identity.
export async function checkIdentity(bundle, mlDsaPublicHex) {
  const pk = hexBytes(mlDsaPublicHex);
  const onChain = await read(bundle.vault, "identity");
  if (keccak256(pk) !== onChain) return { ok: false, reason: "this ML-DSA public key is not the vault's identity" };
  const ok = ml_dsa65.verify(hexBytes(bundle.identity_sig), hexBytes(bundle.action_hash), pk, { context: new TextEncoder().encode("vantyx/v1") });
  return ok ? { ok: true } : { ok: false, reason: "the ML-DSA-65 signature does not match the action" };
}

/// Puts a signed action on chain. Fast: commit, wait one block, reveal. Strict: one execute.
export async function submit(bundle, log = () => {}) {
  const w = wallet(CONFIG.relayerKey);
  const vault = bundle.vault;
  const st = await vaultStatus(vault);
  if (st.nonce !== bundle.nonce) throw new Error(`the vault is at nonce ${st.nonce}, this action is for nonce ${bundle.nonce}`);
  const expected = await read(vault, "actionHash", [bundle.kind, bundle.data]);
  if (expected !== bundle.action_hash) throw new Error("the contract hashes this action differently (wrong vault or chain?)");
  if (bundle.mode === "fast") {
    if (st.mode !== 0) throw new Error("the vault is in strict mode; sign the action again");
    const c = await w.writeContract({ address: vault, abi: VAULT_ABI, functionName: "commit", args: [bundle.fast.commitment] });
    const cr = await pub.waitForTransactionReceipt({ hash: c });
    log(`committed in block ${cr.blockNumber}`);
    // On Arbitrum chains (Robinhood Chain) block.number in a contract is the L1 block, about 12 s apart:
    // retry until the contract accepts the reveal, i.e. until it sees a later block than the commit's.
    for (let i = 0; ; i++) {
      try { await pub.simulateContract({ address: vault, abi: VAULT_ABI, functionName: "reveal", args: [bundle.kind, bundle.data, bundle.fast.preimage], account: w.account }); break; }
      catch (e) { if (i > 40 || !/NotCommitted/.test(e.message)) throw e; await new Promise((r) => setTimeout(r, 1500)); }
    }
    const h = await w.writeContract({ address: vault, abi: VAULT_ABI, functionName: "reveal", args: [bundle.kind, bundle.data, bundle.fast.preimage] });
    return outcome(h, "reveal");
  }
  if (st.mode !== 1) throw new Error("the vault is in fast mode; sign the action again");
  const s = bundle.strict;
  const h = await w.writeContract({ address: vault, abi: VAULT_ABI, functionName: "execute", args: [bundle.kind, bundle.data, s.leaf, s.sig, s.path] });
  return outcome(h, "execute");
}

async function outcome(hash, step) {
  const r = await pub.waitForTransactionReceipt({ hash });
  if (r.status !== "success") throw new Error(`${step} transaction reverted (${hash})`);
  const ev = r.logs.map((l) => { try { return decodeVault(l); } catch { return null; } }).find((e) => e?.eventName === "Executed");
  return { tx: hash, block: Number(r.blockNumber), ok: ev ? ev.args.ok : null, nonce: ev ? Number(ev.args.nonce) : null };
}

import { decodeEventLog } from "viem";
export const decodeVault = (l) => decodeEventLog({ abi: VAULT_ABI, data: l.data, topics: l.topics });

export function hexBytes(h) {
  const s = h.startsWith("0x") ? h.slice(2) : h;
  return Uint8Array.from(s.match(/../g).map((x) => parseInt(x, 16)));
}
