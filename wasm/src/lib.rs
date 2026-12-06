//! Browser bindings for the live demo. Same code as the desktop app, compiled to WebAssembly.
use vantyx_core::hash::hex0x;
use serde_json::{json, Value};
use vantyx_core::{action::Action, hashsig, keys::{verify_dsa, Keys}, qr, seed::Seed, signer, vaultfile::VaultState};
use wasm_bindgen::prelude::*;

fn e<T: ToString>(x: T) -> JsValue {
    JsValue::from_str(&x.to_string())
}

/// A fresh 24-word seed (demo only: it lives in this browser tab).
#[wasm_bindgen]
pub fn new_seed() -> String {
    Seed::generate().words().to_string()
}

fn state(mode: u8, vault: &str, nonce: u64, used: u32, leaf: u32, height: u8, len: u32) -> VaultState {
    VaultState { mode, vault: vault.to_lowercase(), nonce, chain_used: used, next_leaf: leaf, wots_height: height, chain_len: len, ..Default::default() }
}

/// Keys and genesis data for a seed: identity, ML-DSA-65 public key size, hash-chain head and Winternitz root.
#[wasm_bindgen]
pub fn genesis(words: &str, mode: u8, height: u8, len: u32) -> Result<String, JsValue> {
    let s = Seed::from_words(words).map_err(e)?;
    let k = Keys::derive(&s.master(""));
    let st = state(mode, "", 0, 0, 0, height, len);
    // the fields the page shows, computed directly: the full signed genesis adds an SLH-DSA signature, too slow to make here
    Ok(json!({
        "identity": hex0x(&k.identity()), "chain_head": hex0x(&signer::chain(&k, &st).head()), "wots_root": hex0x(&signer::wots(&k, &st).root()),
        "ml_dsa_public_bytes": k.dsa_public().len(), "ml_kem_public_bytes": k.kem_public().len(), "slh_dsa_public_bytes": k.slh_public().len()
    }).to_string())
}

/// Signs an action exactly as the desktop app does, then verifies it again with independent checks.
#[wasm_bindgen]
pub fn sign(words: &str, mode: u8, height: u8, len: u32, chain_id: u64, vault: &str, nonce: u64, used: u32, leaf: u32, action_json: &str) -> Result<String, JsValue> {
    let s = Seed::from_words(words).map_err(e)?;
    let k = Keys::derive(&s.master(""));
    let mut st = state(mode, vault, nonce, used, leaf, height, len);
    let a: Action = serde_json::from_str(action_json).map_err(e)?;
    let signed = signer::sign(&k, &mut st, chain_id, a).map_err(e)?;
    let ah = vantyx_core::hash::parse_h256(&signed.action_hash).map_err(e)?;
    // independent checks, the way a verifier sees it
    let dsa_ok = verify_dsa(&k.dsa_public(), &ah, &hex::decode(signed.identity_sig.trim_start_matches("0x")).map_err(e)?);
    let proof_ok = match (&signed.fast, &signed.strict) {
        (Some(f), _) => {
            let p = vantyx_core::hash::parse_h256(&f.preimage).map_err(e)?;
            let head = signer::chain(&k, &state(mode, vault, nonce, used, leaf, height, len)).element(used);
            vantyx_core::hash::keccak(&[&p]) == head
        }
        (_, Some(x)) => {
            let root = signer::wots(&k, &st).root();
            hashsig::verify_strict(&root, &ah, x)
        }
        _ => false,
    };
    let body = serde_json::to_vec(&signed).map_err(e)?;
    let mut v: Value = serde_json::to_value(&signed).map_err(e)?;
    v["checks"] = json!({ "ml_dsa_65": dsa_ok, "hash_proof": proof_ok });
    v["frames"] = json!(qr::frames(&body));
    v["bytes"] = json!(body.len());
    Ok(v.to_string())
}

/// What the contract would compute for this action (to compare with the live contract's actionHash()).
#[wasm_bindgen]
pub fn action_hash(chain_id: u64, vault: &str, nonce: u64, action_json: &str) -> Result<String, JsValue> {
    let a: Action = serde_json::from_str(action_json).map_err(e)?;
    Ok(json!({
        "action_hash": vantyx_core::hash::hex0x(&vantyx_core::action::action_hash(chain_id, vault, nonce, &a).map_err(e)?),
        "kind": a.kind(), "data": vantyx_core::hash::hex0x(&a.data().map_err(e)?), "description": a.describe()
    }).to_string())
}

/// Tamper test: flips one bit of the action and checks that the Winternitz signature no longer verifies.
#[wasm_bindgen]
pub fn tamper_check(words: &str, height: u8, len: u32, signed_json: &str) -> Result<bool, JsValue> {
    let s = Seed::from_words(words).map_err(e)?;
    let k = Keys::derive(&s.master(""));
    let v: Value = serde_json::from_str(signed_json).map_err(e)?;
    let x: hashsig::StrictSig = serde_json::from_value(v["strict"].clone()).map_err(e)?;
    let mut ah = vantyx_core::hash::parse_h256(v["action_hash"].as_str().unwrap_or("")).map_err(e)?;
    ah[31] ^= 1;
    let root = signer::wots(&k, &state(1, "", 0, 0, 0, height, len)).root();
    Ok(hashsig::verify_strict(&root, &ah, &x))
}
