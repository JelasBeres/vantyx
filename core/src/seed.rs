//! The vault seed: 256 bits of entropy shown as 24 BIP-39 words.
//! The optional passphrase is mixed in by BIP-39 itself, so each passphrase opens a different, valid vault.
//! (The app's duress slot does not use it: the decoy vault has its own random seed, sealed under the duress password.)
use crate::{Error, Result};
use bip39::Mnemonic;
use rand_core::{OsRng, RngCore};
use zeroize::Zeroizing;

pub struct Seed {
    entropy: Zeroizing<[u8; 32]>,
}

impl Seed {
    pub fn generate() -> Self {
        let mut e = Zeroizing::new([0u8; 32]);
        OsRng.fill_bytes(e.as_mut());
        Seed { entropy: e }
    }

    pub fn from_entropy(e: &[u8; 32]) -> Self {
        Seed { entropy: Zeroizing::new(*e) }
    }

    pub fn from_words(words: &str) -> Result<Self> {
        let m = Mnemonic::parse_normalized(&words.split_whitespace().collect::<Vec<_>>().join(" ").to_lowercase())
            .map_err(|e| Error::Input(format!("seed words: {e}")))?;
        let ent = m.to_entropy();
        let e: [u8; 32] = ent.try_into().map_err(|_| Error::Input("a Vantyx seed is 24 words".into()))?;
        Ok(Seed::from_entropy(&e))
    }

    pub fn words(&self) -> Zeroizing<String> {
        let m = Mnemonic::from_entropy(self.entropy.as_ref()).expect("32 bytes is valid entropy");
        Zeroizing::new(m.words().collect::<Vec<_>>().join(" "))
    }

    pub fn entropy(&self) -> &[u8; 32] {
        &self.entropy
    }

    /// The 64-byte BIP-39 seed for a passphrase ("" for the main vault).
    pub fn master(&self, passphrase: &str) -> Zeroizing<[u8; 64]> {
        let m = Mnemonic::from_entropy(self.entropy.as_ref()).expect("32 bytes is valid entropy");
        Zeroizing::new(m.to_seed(passphrase))
    }
}
