//! The vault file on disk. Two slots of the same size, each sealed with its own password
//! (Argon2id, 64 MiB, 3 passes -> XChaCha20-Poly1305). One holds the real vault; the other holds a duress
//! (decoy) vault, or random bytes if none was set up. Nothing in the file says which slot is which,
//! or whether a decoy exists.
use crate::{Error, Result};
use argon2::{Algorithm, Argon2, Params, Version};
use chacha20poly1305::aead::{Aead, KeyInit};
use chacha20poly1305::{XChaCha20Poly1305, XNonce};
use rand_core::{OsRng, RngCore};
use serde::{Deserialize, Serialize};
use zeroize::Zeroizing;

const SLOT_PLAIN: usize = 1024;
const M_KIB: u32 = 64 * 1024;
const T: u32 = 3;

#[derive(Clone, Debug, Serialize, Deserialize, Default)]
pub struct VaultState {
    pub label: String,
    /// Seed entropy (hex). Lives only inside the sealed slot and in memory while unlocked.
    pub entropy: String,
    /// The VantyxVault contract this seed controls (empty until deployed).
    pub vault: String,
    pub mode: u8,
    pub chain_len: u32,
    pub wots_height: u8,
    /// Next action nonce, hash-chain link and one-time key. Kept in step with the contract by "sync".
    pub nonce: u64,
    pub chain_used: u32,
    pub next_leaf: u32,
    /// Key generation number; bumps on every Rotate.
    pub epoch: u32,
    /// Set after signing a rotation ("rotate") or a mode switch ("mode:0" / "mode:1"): the vault signs nothing else
    /// until a status from the chain shows it took effect, so it never signs with keys or a mode the chain has left.
    #[serde(default)]
    pub pending: String,
    pub created: u64,
}

#[derive(Serialize, Deserialize)]
pub struct VaultFile {
    pub format: String,
    pub kdf: String,
    pub slots: [Slot; 2],
}

#[derive(Serialize, Deserialize, Clone)]
pub struct Slot {
    pub salt: String,
    pub nonce: String,
    pub sealed: String,
}

fn kek(password: &str, salt: &[u8]) -> Result<Zeroizing<[u8; 32]>> {
    let p = Params::new(M_KIB, T, 1, Some(32)).map_err(|e| Error::Crypto(e.to_string()))?;
    let mut k = Zeroizing::new([0u8; 32]);
    Argon2::new(Algorithm::Argon2id, Version::V0x13, p).hash_password_into(password.as_bytes(), salt, k.as_mut()).map_err(|e| Error::Crypto(e.to_string()))?;
    Ok(k)
}

fn seal(password: &str, st: Option<&VaultState>) -> Result<Slot> {
    let mut salt = [0u8; 16];
    let mut nonce = [0u8; 24];
    OsRng.fill_bytes(&mut salt);
    OsRng.fill_bytes(&mut nonce);
    let mut plain = Zeroizing::new(vec![0u8; SLOT_PLAIN]);
    match st {
        Some(s) => {
            let j = Zeroizing::new(serde_json::to_vec(s).map_err(|e| Error::Crypto(e.to_string()))?);
            if j.len() + 2 > SLOT_PLAIN {
                return Err(Error::Input("vault state too large".into()));
            }
            plain[0..2].copy_from_slice(&(j.len() as u16).to_be_bytes());
            plain[2..2 + j.len()].copy_from_slice(&j);
            OsRng.fill_bytes(&mut plain[2 + j.len()..]);
        }
        None => OsRng.fill_bytes(&mut plain),
    }
    let k = kek(password, &salt)?;
    let c = XChaCha20Poly1305::new(&chacha20poly1305::Key::from(*k));
    let sealed = c.encrypt(&XNonce::from(nonce), plain.as_slice()).map_err(|_| Error::Crypto("seal failed".into()))?;
    Ok(Slot { salt: hex::encode(salt), nonce: hex::encode(nonce), sealed: hex::encode(sealed) })
}

fn open(password: &str, s: &Slot) -> Option<VaultState> {
    let salt = hex::decode(&s.salt).ok()?;
    let nonce: [u8; 24] = hex::decode(&s.nonce).ok()?.try_into().ok()?;
    let sealed = hex::decode(&s.sealed).ok()?;
    let k = kek(password, &salt).ok()?;
    let c = XChaCha20Poly1305::new(&chacha20poly1305::Key::from(*k));
    let plain = Zeroizing::new(c.decrypt(&XNonce::from(nonce), sealed.as_slice()).ok()?);
    let n = u16::from_be_bytes([plain[0], plain[1]]) as usize;
    serde_json::from_slice(plain.get(2..2 + n)?).ok()
}

impl VaultFile {
    /// `duress`: optional (password, decoy state). Without it the second slot is random noise.
    pub fn create(password: &str, real: &VaultState, duress: Option<(&str, &VaultState)>) -> Result<Self> {
        if password.chars().count() < 10 {
            return Err(Error::Input("use a password of at least 10 characters".into()));
        }
        let a = seal(password, Some(real))?;
        let b = match duress {
            Some((pw, st)) => {
                if pw == password {
                    return Err(Error::Input("the duress password must differ from the real one".into()));
                }
                seal(pw, Some(st))?
            }
            None => {
                let mut junk = [0u8; 16];
                OsRng.fill_bytes(&mut junk);
                seal(&hex::encode(junk), None)?
            }
        };
        let mut coin = [0u8; 1];
        OsRng.fill_bytes(&mut coin);
        let slots = if coin[0] & 1 == 0 { [a, b] } else { [b, a] };
        Ok(VaultFile { format: "vantyx-vault/1".into(), kdf: format!("argon2id m={M_KIB}KiB t={T} p=1; xchacha20-poly1305"), slots })
    }

    /// Opens whichever slot the password fits. Returns the slot number so a later save writes the same slot.
    pub fn unlock(&self, password: &str) -> Result<(usize, VaultState)> {
        for (i, s) in self.slots.iter().enumerate() {
            if let Some(st) = open(password, s) {
                return Ok((i, st));
            }
        }
        Err(Error::Unlock)
    }

    /// Re-seal one slot (after signing, the counters move on). The other slot is left untouched.
    pub fn save_slot(&mut self, slot: usize, password: &str, st: &VaultState) -> Result<()> {
        self.slots[slot] = seal(password, Some(st))?;
        Ok(())
    }
}
