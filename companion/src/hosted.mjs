// Hosted Guardian (Guardian Pro). Vantyx runs one guardian key for every vault that has Pro (a plan active in
// VantyxPlans, or the vault holding the token minimum) and whose on-chain guardian is that key. Rules for a vault can
// only be set by a wallet that paid for its plan or by the vault's own cold address, proven by a wallet signature. A wrong rule can at worst move funds early to the owner's own fixed cold address.
import { parseAbi, parseAbiItem, verifyMessage, getAddress, parseUnits, formatUnits } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { CONFIG } from "./config.mjs";
import { pub, VAULT_ABI } from "./chain.mjs";
import { watch, guardianState } from "./guardian.mjs";

export const PLANS = process.env.VANTYX_PLANS || "0x3C4cF3E1bc45CD44E24C0Ca9F77Bf5e89b9804F7";
const PLANS_FROM = BigInt(process.env.VANTYX_PLANS_FROM || "130747648");
const PLANS_ABI = parseAbi(["function active(address vault) view returns (uint8 plan, uint64 until)"]);
const SUBSCRIBED = parseAbiItem("event Subscribed(address indexed vault, address indexed payer, uint8 plan, bool yearly, uint256 periods, uint256 amount, uint64 until)");
const NAME = { 0: "none", 1: "Guardian Pro", 2: "Team" };

export const hostedGuardian = () => (CONFIG.guardianKey ? privateKeyToAccount(CONFIG.guardianKey).address : null);

// Holding the Vantyx token also gives Guardian Pro: the vault itself must hold at least VANTYX_HOLDER_MIN whole tokens
// of VANTYX_TOKEN. Read on chain every time, so there is nothing to claim, and it ends when the balance drops.
import { tokenAddress } from "./token.mjs";
const ERC20 = parseAbi(["function balanceOf(address) view returns (uint256)", "function decimals() view returns (uint8)", "function symbol() view returns (string)"]);
let tokenMeta = null;
export async function holder(vault) {
  const TOKEN = tokenAddress();
  if (!TOKEN) return { holds: false, reason: "the token launches soon" };
  if (tokenMeta?.address !== TOKEN) {
    const [decimals, symbol] = await Promise.all([
      pub.readContract({ address: TOKEN, abi: ERC20, functionName: "decimals" }),
      pub.readContract({ address: TOKEN, abi: ERC20, functionName: "symbol" }).catch(() => "VANTYX"),
    ]);
    tokenMeta = { address: TOKEN, decimals, symbol, min: parseUnits(process.env.VANTYX_HOLDER_MIN || "0", decimals) };
  }
  const bal = await pub.readContract({ address: TOKEN, abi: ERC20, functionName: "balanceOf", args: [vault] });
  return { holds: tokenMeta.min > 0n && bal >= tokenMeta.min, balance: formatUnits(bal, tokenMeta.decimals), min: formatUnits(tokenMeta.min, tokenMeta.decimals), symbol: tokenMeta.symbol, token: TOKEN };
}

export async function plan(vault) {
  const [p, until] = await pub.readContract({ address: PLANS, abi: PLANS_ABI, functionName: "active", args: [vault] });
  return { plan: Number(p), name: NAME[Number(p)], until: Number(until) };
}

/// Wallets that have paid for this vault, read from the contract's own events.
export async function payers(vault) {
  const head = await pub.getBlockNumber();
  const out = new Set();
  const STEP = 2_000_000n;
  for (let from = PLANS_FROM; from <= head; from += STEP) {
    const to = from + STEP - 1n > head ? head : from + STEP - 1n;
    const logs = await pub.getLogs({ address: PLANS, event: SUBSCRIBED, args: { vault }, fromBlock: from, toBlock: to });
    for (const l of logs) out.add(l.args.payer.toLowerCase());
  }
  return out;
}

export const rulesMessage = (vault, r, ts) =>
  `Vantyx hosted Guardian rules\nvault: ${vault.toLowerCase()}\nmax single: ${r.maxSingle || "none"}\nmax daily: ${r.maxDaily || "none"}\ntime: ${ts}`;

export async function setRules({ vault, maxSingle, maxDaily, ts, signature }) {
  vault = getAddress(String(vault).toLowerCase());
  if (Math.abs(Date.now() / 1000 - Number(ts)) > 600) throw new Error("the signed message is too old; sign again");
  const p = await plan(vault);
  const h = p.plan ? { holds: false } : await holder(vault).catch(() => ({ holds: false }));
  if (!p.plan && !h.holds) throw new Error("this vault has no Guardian Pro: no active plan, and it doesn't hold the token minimum");
  const message = rulesMessage(vault, { maxSingle, maxDaily }, ts);
  // who may set rules: a wallet that paid for the plan, or the vault's own cold address (fixed by the vault's
  // signature and held by the owner), which is how token holders, who paid nobody, set theirs
  const cold = await pub.readContract({ address: vault, abi: VAULT_ABI, functionName: "evacuateTo" }).catch(() => null);
  const allowed = new Set(await payers(vault));
  if (cold && !/^0x0{40}$/i.test(cold)) allowed.add(cold.toLowerCase());
  let signer = null;
  for (const a of allowed) if (await verifyMessage({ address: a, message, signature })) signer = a;
  if (!signer) throw new Error("rules can only be set by a wallet that paid for this vault's plan, or by the vault's cold address");
  watch(vault, { maxSingle: maxSingle || null, maxDaily: maxDaily || null, unknownOwner: false });
  return status(vault);
}

export async function status(vault) {
  vault = getAddress(String(vault).toLowerCase());
  const [p, guardian, h] = await Promise.all([plan(vault), pub.readContract({ address: vault, abi: VAULT_ABI, functionName: "guardian" }).catch(() => null), holder(vault).catch(() => ({ holds: false }))]);
  const g = guardianState(vault);
  const hg = hostedGuardian();
  return {
    vault, ...p, holder: h, pro: !!(p.plan || h.holds), hostedGuardian: hg, vaultGuardian: guardian,
    guardianIsHosted: !!(hg && guardian && guardian.toLowerCase() === hg.toLowerCase()),
    rules: g?.rules || null, events: (g?.events || []).slice(0, 20),
  };
}

/// Only vaults with an active plan and the hosted guardian set get watched.
export async function eligible(vault) {
  const s = await status(vault).catch(() => null);
  return !!(s && s.pro && s.guardianIsHosted);
}

/// Agents and the Guardian are part of Guardian Pro: a paid plan, or the vault holding the token minimum.
/// Core (free) is the offline vault and its post-quantum keys.
/// Set VANTYX_REQUIRE_PLAN=0 only for local test chains, where the plan contract does not exist.
export async function requirePro(vault) {
  if (process.env.VANTYX_REQUIRE_PLAN === "0") return;
  vault = getAddress(String(vault).toLowerCase());
  const p = await plan(vault).catch(() => ({ plan: 0 }));
  if (p.plan) return;
  const h = await holder(vault).catch(() => ({ holds: false }));
  if (h.holds) return;
  throw new Error(`agents and the Guardian need Guardian Pro for this vault: subscribe at https://vantyxvault.com/subscribe/?vault=${vault}${tokenAddress() ? `, or keep at least ${h.min} ${h.symbol} in the vault` : ""}`);
}
