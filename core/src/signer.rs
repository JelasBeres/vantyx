//! Turning an approved action into something the chain accepts, and moving the vault's counters on.
use crate::action::{action_hash, hexs, Action, FastAuth, Signed};
use crate::hash::{hex0x, keccak, parse_addr, shake32, H256};
use crate::hashsig::{commitment, HashChain, Wots};
use crate::keys::Keys;
use crate::vaultfile::VaultState;
use crate::{Error, Result};
use serde::{Deserialize, Serialize};

pub const DEFAULT_CHAIN_LEN: u32 = 2048;
pub const DEFAULT_WOTS_HEIGHT: u8 = 10;

fn epoch_secret(base: &H256, epoch: u32) -> H256 {
    keccak(&[base, &epoch.to_be_bytes()])
}

pub fn chain(keys: &Keys, st: &VaultState) -> HashChain {
    HashChain::new(&epoch_secret(&keys.chain_seed, st.epoch), st.chain_len)
}

pub fn wots(keys: &Keys, st: &VaultState) -> Wots {
    Wots::new(&epoch_secret(&keys.wots_seed, st.epoch), st.wots_height)
}

const ZERO_ADDR: &str = "0x0000000000000000000000000000000000000000";

/// What the contract is deployed with, signed by the vault. The guardian and the cold address are part of it, so the
/// companion deploys exactly what the owner approved offline. The companion checks both signatures before deploying
/// and keeps the three public keys: ML-DSA-65 for every action, SLH-DSA-128s for rotations, ML-KEM-768 for status QRs.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Genesis {
    pub chain_id: u64,
    pub identity: String,
    pub chain_head: String,
    pub chain_len: u32,
    pub wots_root: String,
    pub wots_height: u8,
    pub mode: u8,
    pub guardian: String,
    pub evacuate_to: String,
    pub ml_dsa_public: String,
    pub slh_dsa_public: String,
    pub ml_kem_public: String,
    /// SHAKE-256 of everything above; both signatures are over it.
    pub statement: String,
    pub dsa_sig: String,
    pub slh_sig: String,
}

fn addr_or_zero(a: Option<&str>) -> Result<String> {
    match a.map(str::trim).filter(|a| !a.is_empty()) {
        None => Ok(ZERO_ADDR.into()),
        Some(a) => {
            parse_addr(a)?;
            Ok(a.to_lowercase())
        }
    }
}

/// The 32 bytes both genesis signatures cover. The companion recomputes it the same way (companion/src/pq.mjs).
pub fn genesis_statement(g: &Genesis) -> Result<H256> {
    let h = |x: &str| hex::decode(x.trim_start_matches("0x")).map_err(|e| Error::Input(e.to_string()));
    Ok(shake32(
        "genesis",
        &[
            &g.chain_id.to_be_bytes(),
            &h(&g.identity)?,
            &h(&g.chain_head)?,
            &g.chain_len.to_be_bytes(),
            &h(&g.wots_root)?,
            &[g.wots_height],
            &[g.mode],
            &parse_addr(&g.guardian)?,
            &parse_addr(&g.evacuate_to)?,
            &h(&g.ml_dsa_public)?,
            &h(&g.slh_dsa_public)?,
            &h(&g.ml_kem_public)?,
        ],
    ))
}

pub fn genesis(keys: &Keys, st: &VaultState, chain_id: u64, guardian: Option<&str>, evacuate_to: Option<&str>) -> Result<Genesis> {
    let mut g = Genesis {
        chain_id,
        identity: hex0x(&keys.identity()),
        chain_head: hex0x(&chain(keys, st).head()),
        chain_len: st.chain_len,
        wots_root: hex0x(&wots(keys, st).root()),
        wots_height: st.wots_height,
        mode: st.mode,
        guardian: addr_or_zero(guardian)?,
        evacuate_to: addr_or_zero(evacuate_to)?,
        ml_dsa_public: hex0x(&keys.dsa_public()),
        slh_dsa_public: hex0x(&keys.slh_public()),
        ml_kem_public: hex0x(&keys.kem_public()),
        statement: String::new(),
        dsa_sig: String::new(),
        slh_sig: String::new(),
    };
    if (g.guardian == ZERO_ADDR) != (g.evacuate_to == ZERO_ADDR) {
        return Err(Error::Input("set both the guardian and the cold address, or neither".into()));
    }
    let stm = genesis_statement(&g)?;
    g.statement = hex0x(&stm);
    g.dsa_sig = hex0x(&keys.sign_dsa(&stm)?);
    g.slh_sig = hex0x(&keys.sign_slh(&stm)?);
    Ok(g)
}

/// Signs `action` for the vault's current nonce in its current mode and advances the counters.
/// The caller must save the vault file afterwards, before the result leaves the offline machine,
/// so a one-time key or chain link can never be used twice.
pub fn sign(keys: &Keys, st: &mut VaultState, chain_id: u64, action: Action) -> Result<Signed> {
    if st.vault.is_empty() {
        return Err(Error::Input("this vault has no contract address yet; deploy it and enter the address first".into()));
    }
    if matches!(action, Action::Rotate { .. }) {
        return Err(Error::Input("use rotate() to make a Rotate action".into()));
    }
    waiting(st)?;
    let next = if let Action::SetMode { mode } = action { Some(format!("mode:{mode}")) } else { None };
    let out = sign_inner(keys, st, chain_id, action)?;
    if let Some(p) = next {
        st.pending = p;
    }
    Ok(out)
}

/// Refuses to sign while a rotation or mode switch is waiting for the chain.
fn waiting(st: &VaultState) -> Result<()> {
    match st.pending.as_str() {
        "" => Ok(()),
        "rotate" => Err(Error::Input("waiting for your key rotation: once the companion has put it on chain, scan its status QR in Sync".into())),
        _ => Err(Error::Input("waiting for your mode switch: once the companion has put it on chain, scan its status QR in Sync".into())),
    }
}

/// Builds and signs the Rotate action for the next epoch, also with SLH-DSA. The vault then waits for a status
/// from the chain with the new epoch (see `sync`).
pub fn rotate(keys: &Keys, st: &mut VaultState, chain_id: u64) -> Result<Signed> {
    if st.vault.is_empty() {
        return Err(Error::Input("this vault has no contract address yet; deploy it before rotating keys".into()));
    }
    waiting(st)?;
    let next = VaultState { epoch: st.epoch + 1, ..st.clone() };
    let a = Action::Rotate { chain_head: hex0x(&chain(keys, &next).head()), chain_len: next.chain_len, wots_root: hex0x(&wots(keys, &next).root()) };
    let mut s = sign_inner(keys, st, chain_id, a)?;
    s.slh_sig = Some(hex0x(&keys.sign_slh(&crate::hash::parse_h256(&s.action_hash)?)?));
    st.pending = "rotate".into();
    Ok(s)
}

fn sign_inner(keys: &Keys, st: &mut VaultState, chain_id: u64, action: Action) -> Result<Signed> {
    let ah = action_hash(chain_id, &st.vault, st.nonce, &action)?;
    let (mode, fast, strict) = if st.mode == 0 {
        let k = st.chain_used + 1;
        let p = chain(keys, st).preimage(k)?;
        st.chain_used = k;
        ("fast", Some(FastAuth { index: k, preimage: hex0x(&p), commitment: hex0x(&commitment(&ah, &p)) }), None)
    } else {
        let s = wots(keys, st).sign(st.next_leaf, &ah)?;
        st.next_leaf += 1;
        ("strict", None, Some(s))
    };
    let signed = Signed {
        v: 1,
        chain: chain_id,
        vault: st.vault.clone(),
        nonce: st.nonce,
        kind: action.kind(),
        data: hexs(&action.data()?),
        action_hash: hex0x(&ah),
        mode: mode.into(),
        fast,
        strict,
        identity_sig: hexs(&keys.sign_dsa(&ah)?),
        slh_sig: None,
        description: action.describe(),
        action,
    };
    st.nonce += 1;
    Ok(signed)
}

/// What the online companion reports back (by QR) so the offline vault can catch up after a restore.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct ChainView {
    pub vault: String,
    pub nonce: u64,
    pub chain_used: u32,
    pub next_leaf: u32,
    pub mode: u8,
    /// Key generation on chain. Older companions leave it out (then 0).
    #[serde(default)]
    pub epoch: u32,
}

/// Counters only ever move forward: a stale or forged view can't make the vault re-use a key. A newer epoch (a
/// rotation the chain confirmed, or one made before a restore) switches to that epoch's keys and its counters.
pub fn sync(st: &mut VaultState, v: &ChainView) -> Result<()> {
    if !st.vault.eq_ignore_ascii_case(&v.vault) {
        return Err(Error::Input("this status is for another vault".into()));
    }
    if v.epoch < st.epoch {
        return Err(Error::Input("this status is older than the vault's current keys; ask the companion for a fresh one".into()));
    }
    if v.epoch > st.epoch {
        st.epoch = v.epoch;
        st.chain_used = v.chain_used;
        st.next_leaf = v.next_leaf;
        if st.pending == "rotate" {
            st.pending.clear();
        }
    } else {
        st.chain_used = st.chain_used.max(v.chain_used);
        st.next_leaf = st.next_leaf.max(v.next_leaf);
    }
    st.nonce = st.nonce.max(v.nonce);
    st.mode = v.mode;
    if st.pending == format!("mode:{}", v.mode) {
        st.pending.clear();
    }
    Ok(())
}

/// Opens a status QR the companion encrypted to this vault's ML-KEM-768 key: ML-KEM shared secret ->
/// SHAKE-256 key -> XChaCha20-Poly1305. A status meant for another vault does not open.
pub fn open_sync(keys: &Keys, ct: &str, nonce: &str, sealed: &str) -> Result<ChainView> {
    use chacha20poly1305::aead::{Aead, KeyInit, Payload};
    use chacha20poly1305::{XChaCha20Poly1305, XNonce};
    let h = |x: &str| hex::decode(x.trim_start_matches("0x")).map_err(|e| Error::Input(e.to_string()));
    let ss = keys.kem_decapsulate(&h(ct)?)?;
    let key = zeroize::Zeroizing::new(shake32("sync", &[ss.as_slice()]));
    let n: [u8; 24] = h(nonce)?.try_into().map_err(|_| Error::Input("bad status nonce".into()))?;
    let plain = XChaCha20Poly1305::new(&chacha20poly1305::Key::from(*key))
        .decrypt(&XNonce::from(n), Payload { msg: &h(sealed)?, aad: b"vantyx/sync" })
        .map_err(|_| Error::Input("this status was not made for this vault".into()))?;
    serde_json::from_slice(&plain).map_err(|e| Error::Input(e.to_string()))
}
