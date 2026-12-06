// The public keys of every vault this companion relays for, kept in <data>/identities.json as { dsa, slh, kem }
// (older files stored the ML-DSA key alone). Shared by the dashboard server and the command line, so both refuse the
// same things: no action is relayed without a valid ML-DSA-65 signature, no rotation without a valid SLH-DSA-128s one.
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { CONFIG } from "./config.mjs";
import { vaultStatus, checkIdentity } from "./chain.mjs";
import { verifyGenesis, verifySlh } from "./pq.mjs";

const FILE = join(CONFIG.dataDir, "identities.json");
const ids = existsSync(FILE) ? JSON.parse(readFileSync(FILE, "utf8")) : {};
for (const [k, v] of Object.entries(ids)) if (typeof v === "string") ids[k] = { dsa: v };
const save = () => writeFileSync(FILE, JSON.stringify(ids), { mode: 0o600 });

export const keysOf = (vault) => ids[String(vault).toLowerCase()] || null;

/// After a deploy from a genesis this companion already checked.
export function remember(vault, g) {
  ids[String(vault).toLowerCase()] = { dsa: g.ml_dsa_public, slh: g.slh_dsa_public, kem: g.ml_kem_public };
  save();
}

/// A vault deployed elsewhere: check the genesis signatures and that its identity is the one the contract holds.
export async function register(vault, g) {
  verifyGenesis(g, CONFIG.chainId);
  const st = await vaultStatus(vault);
  if (String(st.identity).toLowerCase() !== g.identity.toLowerCase()) throw new Error("this genesis belongs to another vault");
  remember(vault, g);
}

/// Throws unless the bundle carries the vault's ML-DSA-65 signature (and, for a rotation, its SLH-DSA-128s one).
export async function verifyBundle(bundle) {
  const k = keysOf(bundle.vault);
  if (!k?.dsa) throw new Error("this companion doesn't know the vault's keys yet: scan its deploy QR once (dashboard: Deploy → I already have a vault; command line: vantyx register <vault> <genesis-frames.txt>)");
  const identity = await checkIdentity(bundle, k.dsa);
  if (!identity.ok) throw new Error(identity.reason);
  if (bundle.kind === 7) {
    if (!k.slh) throw new Error("scan the vault's deploy QR once so this companion knows its SLH-DSA key");
    if (!bundle.slh_sig || !verifySlh(bundle.slh_sig, bundle.action_hash, k.slh)) throw new Error("the SLH-DSA-128s signature on this rotation is missing or wrong");
  }
  return identity;
}
