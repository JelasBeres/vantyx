// The vault's three post-quantum keys on the online side, mirroring vantyx-core:
//   ML-DSA-65 (FIPS 204)     identity signature on every action, and on the genesis statement
//   SLH-DSA-SHAKE-128s (205) conservative hash-based signature on the genesis statement and on every key rotation
//   ML-KEM-768 (FIPS 203)    the status QR (sync) is encrypted to it, so only that vault can read it
import { keccak256, getAddress } from "viem";
import { ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";
import { slh_dsa_shake_128s } from "@noble/post-quantum/slh-dsa.js";
import { ml_kem768 } from "@noble/post-quantum/ml-kem.js";
import { shake256 } from "@noble/hashes/sha3.js";
import { xchacha20poly1305 } from "@noble/ciphers/chacha.js";
import { randomBytes } from "node:crypto";

const CTX = new TextEncoder().encode("vantyx/v1");
export const bytes = (h) => Uint8Array.from(Buffer.from(String(h).replace(/^0x/, ""), "hex"));
const hex = (b) => "0x" + Buffer.from(b).toString("hex");
const be = (n, len) => { const b = new Uint8Array(len); let v = BigInt(n); for (let i = len - 1; i >= 0; i--) { b[i] = Number(v & 0xffn); v >>= 8n; } return b; };

/// Same as vantyx-core hash::shake: SHAKE-256("vantyx/" || label || 0x00 || for each part: u32 length || part).
export function shake(label, parts, n = 32) {
  const chunks = [new TextEncoder().encode("vantyx/" + label), new Uint8Array([0])];
  for (const p of parts) chunks.push(be(p.length, 4), p);
  return shake256(Buffer.concat(chunks.map((c) => Buffer.from(c))), { dkLen: n });
}

export function genesisStatement(g) {
  return shake("genesis", [
    be(g.chain_id, 8), bytes(g.identity), bytes(g.chain_head), be(g.chain_len, 4), bytes(g.wots_root),
    new Uint8Array([g.wots_height]), new Uint8Array([g.mode]), bytes(g.guardian), bytes(g.evacuate_to),
    bytes(g.ml_dsa_public), bytes(g.slh_dsa_public), bytes(g.ml_kem_public),
  ]);
}

/// Checks a genesis from the offline app: the identity is the hash of its ML-DSA key, and both ML-DSA-65 and
/// SLH-DSA-128s signed exactly these values (including the guardian and the cold address).
export function verifyGenesis(g, chainId) {
  for (const k of ["identity", "chain_head", "wots_root", "guardian", "evacuate_to", "ml_dsa_public", "slh_dsa_public", "ml_kem_public", "statement", "dsa_sig", "slh_sig"])
    if (!g?.[k]) throw new Error(`genesis is missing ${k}: update Vantyx Vault and show the deploy QR again`);
  if (Number(g.chain_id) !== Number(chainId)) throw new Error(`this genesis is for chain ${g.chain_id}, the companion is on ${chainId}`);
  if (keccak256(bytes(g.ml_dsa_public)) !== g.identity.toLowerCase()) throw new Error("the identity is not the hash of the ML-DSA-65 key");
  const stm = genesisStatement(g);
  if (hex(stm) !== g.statement.toLowerCase()) throw new Error("the genesis statement does not match its fields");
  if (!ml_dsa65.verify(bytes(g.dsa_sig), stm, bytes(g.ml_dsa_public), { context: CTX })) throw new Error("the ML-DSA-65 signature on the genesis is wrong");
  if (!slh_dsa_shake_128s.verify(bytes(g.slh_sig), stm, bytes(g.slh_dsa_public), { context: CTX })) throw new Error("the SLH-DSA-128s signature on the genesis is wrong");
  return { guardian: getAddress(g.guardian), evacuateTo: getAddress(g.evacuate_to) };
}

export const verifySlh = (sigHex, msgHex, pkHex) => slh_dsa_shake_128s.verify(bytes(sigHex), bytes(msgHex), bytes(pkHex), { context: CTX });

/// Encrypts the vault's status to its ML-KEM-768 key: shared secret -> SHAKE-256 key -> XChaCha20-Poly1305.
export function sealSync(view, kemPublicHex) {
  const { cipherText, sharedSecret } = ml_kem768.encapsulate(bytes(kemPublicHex));
  const key = shake("sync", [sharedSecret]);
  const nonce = new Uint8Array(randomBytes(24));
  const sealed = xchacha20poly1305(key, nonce, new TextEncoder().encode("vantyx/sync")).encrypt(new TextEncoder().encode(JSON.stringify(view)));
  return { type: "sync-kem", ct: hex(cipherText), nonce: hex(nonce), sealed: hex(sealed) };
}
