// Online agents. Each has its own hot key, and can only spend what the offline vault allowed it (on chain:
// daily cap, total cap, expiry, optional fixed recipient). Losing an agent key loses at most its allowance.
//   scheduled  pays a fixed amount to a fixed address every N seconds
//   x402       pays HTTP 402 invoices for an API it calls, within a per-invoice maximum
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { stringToHex, pad } from "viem";
import { CONFIG } from "./config.mjs";
import { pub, wallet, VAULT_ABI, remaining } from "./chain.mjs";

const FILE = join(CONFIG.dataDir, "agents.json");
const D = existsSync(FILE) ? JSON.parse(readFileSync(FILE, "utf8")) : { agents: [] };
const load = () => D;
const save = () => writeFileSync(FILE, JSON.stringify(D, null, 1), { mode: 0o600 });
const pub_ = ({ key, ...rest }) => rest; // never send keys to the dashboard

export function listAgents() {
  return load().agents.map(pub_);
}

export async function createAgent({ name, kind, vault, to, amount, everySeconds, maxPerInvoice }) {
  if (!["scheduled", "x402"].includes(kind)) throw new Error("kind must be scheduled or x402");
  if (!/^0x[0-9a-fA-F]{40}$/.test(vault || "")) throw new Error("vault address required");
  await (await import("./hosted.mjs")).requirePro(vault);
  const key = generatePrivateKey();
  const a = {
    id: crypto.randomUUID().slice(0, 8), name: name || kind, kind, vault, address: privateKeyToAccount(key).address, key,
    to: to || null, amount: amount ? String(amount) : null, everySeconds: everySeconds ? Number(everySeconds) : null,
    maxPerInvoice: maxPerInvoice ? String(maxPerInvoice) : null, paused: false, lastRun: 0, history: [],
  };
  const d = load();
  d.agents.push(a);
  save();
  return pub_(a);
}

export function updateAgent(id, patch) {
  const d = load();
  const a = d.agents.find((x) => x.id === id);
  if (!a) throw new Error("no such agent");
  for (const k of ["paused", "name", "to", "amount", "everySeconds", "maxPerInvoice"]) if (k in patch) a[k] = patch[k];
  save();
  return pub_(a);
}

const memo = (s) => pad(stringToHex(String(s).slice(0, 31)), { size: 32, dir: "right" });

async function pay(a, to, amount, note) {
  const w = wallet(a.key);
  const hash = await w.writeContract({ address: a.vault, abi: VAULT_ABI, functionName: "agentPay", args: [to, BigInt(amount), memo(note)] });
  const r = await pub.waitForTransactionReceipt({ hash });
  if (r.status !== "success") throw new Error(`payment reverted (${hash})`);
  return hash;
}

function record(id, entry) {
  const d = load();
  const a = d.agents.find((x) => x.id === id);
  if (!a) return;
  a.history.unshift({ at: Date.now(), ...entry });
  a.history = a.history.slice(0, 50);
  if (entry.ran) a.lastRun = Date.now();
  save();
}

/// One pass of the scheduler: every scheduled agent that is due pays once, if its allowance still covers it.
export async function tick(log = console.log) {
  const { requirePro } = await import("./hosted.mjs");
  const pro = new Map();
  for (const a of load().agents) {
    if (!pro.has(a.vault)) pro.set(a.vault, await requirePro(a.vault).then(() => true, () => false));
    if (!pro.get(a.vault)) continue;
    if (a.kind !== "scheduled" || a.paused || !a.everySeconds) continue;
    if (Date.now() - a.lastRun < a.everySeconds * 1000) continue;
    try {
      const left = await remaining(a.vault, a.address);
      if (BigInt(left.today) < BigInt(a.amount)) {
        record(a.id, { ran: true, ok: false, note: "allowance does not cover this payment today" });
        continue;
      }
      const tx = await pay(a, a.to, a.amount, `sched-${a.id}`);
      record(a.id, { ran: true, ok: true, tx, amount: a.amount, to: a.to });
      log(`agent ${a.name} paid ${a.amount} to ${a.to} (${tx})`);
    } catch (e) {
      record(a.id, { ran: true, ok: false, note: e.shortMessage || e.message });
    }
  }
}

/// x402-style fetch for an agent: on "402 Payment Required" with a JSON invoice
///   { "payTo": "0x…", "amount": "…", "asset": "<USDG address>", "invoice": "<id>" }
/// it pays through the vault (within maxPerInvoice and the on-chain allowance) and retries with
///   X-PAYMENT: <invoice>:<tx hash>
export async function agentFetch(id, url, init = {}) {
  const a = load().agents.find((x) => x.id === id);
  if (!a || a.kind !== "x402") throw new Error("not an x402 agent");
  if (a.paused) throw new Error("agent is paused");
  await (await import("./hosted.mjs")).requirePro(a.vault);
  let res = await fetch(url, init);
  if (res.status !== 402) return res;
  const inv = await res.json();
  if (String(inv.asset).toLowerCase() !== CONFIG.usdg.toLowerCase()) throw new Error("invoice is not in USDG");
  if (a.maxPerInvoice && BigInt(inv.amount) > BigInt(a.maxPerInvoice)) throw new Error(`invoice ${inv.amount} is above this agent's limit ${a.maxPerInvoice}`);
  const tx = await pay(a, inv.payTo, inv.amount, inv.invoice);
  record(a.id, { ran: true, ok: true, tx, amount: inv.amount, to: inv.payTo, note: `x402 ${url}` });
  return fetch(url, { ...init, headers: { ...(init.headers || {}), "X-PAYMENT": `${inv.invoice}:${tx}` } });
}
