// Guardian: watches each vault around the clock and calls evacuate() when a rule trips. evacuate() can only send
// everything to the address the offline vault fixed, and it cancels every agent allowance, so a stolen guardian key
// cannot steal; at worst it moves funds to the owner's own cold address early.
//
// Rules (per vault, all optional):
//   maxSingle     one outflow above this amount (USDG units)
//   maxDaily      total outflow in 24 h above this amount
//   unknownOwner  an owner action executed that this companion never relayed (someone else holds a proof)
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { CONFIG } from "./config.mjs";
import { pub, wallet, VAULT_ABI, ERC20, decodeVault } from "./chain.mjs";
import { parseAbiItem } from "viem";

const FILE = join(CONFIG.dataDir, "guardian.json");
// one in-memory copy, written through on every change (the scanner and the relayer share it)
const D = existsSync(FILE) ? JSON.parse(readFileSync(FILE, "utf8")) : { vaults: {} };
const load = () => D;
const save = () => writeFileSync(FILE, JSON.stringify(D, null, 1), { mode: 0o600 });

export function watch(vault, rules) {
  const d = load();
  const v = d.vaults[vault] || { rules: {}, from: null, outflows: [], events: [], relayed: [], tripped: false };
  v.rules = { maxSingle: rules.maxSingle ? String(rules.maxSingle) : null, maxDaily: rules.maxDaily ? String(rules.maxDaily) : null, unknownOwner: !!rules.unknownOwner };
  d.vaults[vault] = v;
  save();
  return v;
}

export function guardianState(vault) {
  return load().vaults[vault] || null;
}

/// The relayer tells the guardian about every action it put on chain, so "unknownOwner" can tell them apart.
export function noteRelayed(vault, actionHash) {
  const d = load();
  if (!d.vaults[vault]) return;
  d.vaults[vault].relayed.push(actionHash.toLowerCase());
  save();
}

function event(v, e) {
  v.events.unshift({ at: Date.now(), ...e });
  v.events = v.events.slice(0, 100);
}

async function evacuate(vault, v, why, log) {
  if (v.tripped) return;
  v.tripped = true;
  if (v.pending !== why) event(v, { kind: "trip", note: why });
  v.pending = why; // kept until an evacuation succeeds, so a failed attempt is retried on every pass
  try {
    const w = wallet(CONFIG.guardianKey);
    const hash = await w.writeContract({ address: vault, abi: VAULT_ABI, functionName: "evacuate", args: [[CONFIG.usdg, ...(process.env.VANTYX_TOKEN ? [process.env.VANTYX_TOKEN] : [])]] }); // ETH goes too
    const r = await pub.waitForTransactionReceipt({ hash });
    event(v, { kind: "evacuated", ok: r.status === "success", tx: hash });
    if (r.status === "success") v.pending = null;
    else v.tripped = false;
    log(`guardian evacuated ${vault}: ${why} (${hash})`);
  } catch (e) {
    v.tripped = false; // try again next pass
    event(v, { kind: "evacuate-failed", note: e.shortMessage || e.message });
  }
}

const TRANSFER = parseAbiItem("event Transfer(address indexed from, address indexed to, uint256 value)");

/// One pass over all watched vaults: read new logs since the last block seen, apply the rules.
export async function scan(log = console.log) {
  const d = load();
  const head = await pub.getBlockNumber();
  for (const [vault, v] of Object.entries(d.vaults)) {
    // hosted mode: only vaults with an active plan whose guardian is ours
    if (process.env.VANTYX_HOSTED && !(await (await import("./hosted.mjs")).eligible(vault))) continue;
    const from = v.from == null ? head : BigInt(v.from) + 1n;
    if (from > head) continue;
    const [outs, own] = await Promise.all([
      pub.getLogs({ address: CONFIG.usdg, event: TRANSFER, args: { from: vault }, fromBlock: from, toBlock: head }),
      pub.getLogs({ address: vault, fromBlock: from, toBlock: head }),
    ]);
    v.from = head.toString();
    if (v.pending && !v.tripped) await evacuate(vault, v, v.pending, log);
    const now = Date.now();
    for (const o of outs) {
      const amt = o.args.value;
      v.outflows.push({ at: now, amount: amt.toString(), to: o.args.to, tx: o.transactionHash });
      event(v, { kind: "outflow", amount: amt.toString(), to: o.args.to, tx: o.transactionHash });
      if (v.rules.maxSingle && amt > BigInt(v.rules.maxSingle)) await evacuate(vault, v, `single outflow ${amt} above ${v.rules.maxSingle}`, log);
    }
    v.outflows = v.outflows.filter((o) => now - o.at < 86_400_000);
    const day = v.outflows.reduce((s, o) => s + BigInt(o.amount), 0n);
    if (v.rules.maxDaily && day > BigInt(v.rules.maxDaily)) await evacuate(vault, v, `24 h outflow ${day} above ${v.rules.maxDaily}`, log);
    for (const l of own) {
      let e;
      try { e = decodeVault(l); } catch { continue; }
      if (e.eventName === "Executed" && v.rules.unknownOwner && !v.relayed.includes(e.args.actionHash.toLowerCase()))
        await evacuate(vault, v, `owner action ${e.args.actionHash} was not relayed by this companion`, log);
      if (e.eventName === "Evacuated") event(v, { kind: "evacuated-onchain", tx: l.transactionHash });
    }
  }
  save();
}
