//! Key derivation. Every key comes from the 64-byte master seed through SHAKE-256 with its own label,
//! so the same 24 words always give the same keys and no key reveals another.
use crate::hash::{keccak, shake, shake32, H256};
use crate::{Error, Result};
use ml_dsa::{EncodedSignature, EncodedVerifyingKey, MlDsa65, Signature as DsaSig, SigningKey as DsaSk, VerifyingKey as DsaVk};
use ml_kem::{DecapsulationKey768, MlKem768};
use zeroize::Zeroizing;

/// Context string bound into every ML-DSA signature the vault makes.
pub const DSA_CTX: &[u8] = b"vantyx/v1";

pub struct Keys {
    pub dsa: DsaSk<MlDsa65>,
    pub kem: DecapsulationKey768,
    pub slh: slh_dsa::SigningKey<slh_dsa::Shake128s>,
    /// Secret for the fast-mode hash chain.
    pub chain_seed: Zeroizing<H256>,
    /// Secret for the strict-mode Winternitz keys.
    pub wots_seed: Zeroizing<H256>,
}

impl Keys {
    pub fn derive(master: &[u8; 64]) -> Self {
        let d = shake32("ml-dsa-65", &[master]);
        let dsa = DsaSk::<MlDsa65>::from_seed(&d.into());
        let k = shake("ml-kem-768", &[master], 64);
        let mut ks = [0u8; 64];
        ks.copy_from_slice(&k);
        let kem = DecapsulationKey768::from_seed(ks.into());
        let s = shake("slh-dsa-shake-128s", &[master], 48);
        let slh = slh_dsa::SigningKey::<slh_dsa::Shake128s>::slh_keygen_internal(&s[0..16], &s[16..32], &s[32..48]);
        Keys {
            dsa,
            kem,
            slh,
            chain_seed: Zeroizing::new(shake32("hash-chain", &[master])),
            wots_seed: Zeroizing::new(shake32("wots", &[master])),
        }
    }

    pub fn dsa_public(&self) -> Vec<u8> {
        self.dsa.expanded_key().verifying_key().encode().as_slice().to_vec()
    }

    /// The vault's identity: Keccak-256 of its ML-DSA-65 public key. Stored in the contract so anyone can check
    /// that an ML-DSA signature came from this vault.
    pub fn identity(&self) -> H256 {
        keccak(&[&self.dsa_public()])
    }

    pub fn kem_public(&self) -> Vec<u8> {
        use ml_kem::kem::KeyExport;
        let _ = std::marker::PhantomData::<MlKem768>;
        self.kem.encapsulation_key().to_bytes().as_slice().to_vec()
    }

    pub fn slh_public(&self) -> Vec<u8> {
        self.slh.as_ref().to_vec()
    }

    pub fn sign_dsa(&self, msg: &[u8]) -> Result<Vec<u8>> {
        let s = self.dsa.expanded_key().sign_deterministic(msg, DSA_CTX).map_err(|e| Error::Crypto(format!("ml-dsa: {e:?}")))?;
        Ok(s.encode().as_slice().to_vec())
    }

    /// Opens a key the companion encapsulated to this vault's ML-KEM-768 public key (FIPS 203). Used to read the
    /// status QR, which the companion encrypts so only this vault can read it.
    pub fn kem_decapsulate(&self, ct: &[u8]) -> Result<Zeroizing<[u8; 32]>> {
        use ml_kem::kem::Decapsulate;
        let k = self.kem.decapsulate_slice(ct).map_err(|_| Error::Crypto("ml-kem: wrong ciphertext length".into()))?;
        let mut out = Zeroizing::new([0u8; 32]);
        out.copy_from_slice(k.as_slice());
        Ok(out)
    }

    /// SLH-DSA (FIPS 205, SHAKE-128s) is the slow, conservative hash-based signature. It signs the two moments that
    /// define the vault's keys: the genesis statement the contract is deployed from, and every key rotation.
    pub fn sign_slh(&self, msg: &[u8]) -> Result<Vec<u8>> {
        let s = self.slh.try_sign_with_context(msg, DSA_CTX, None).map_err(|e| Error::Crypto(format!("slh-dsa: {e:?}")))?;
        Ok(s.to_vec())
    }
}

pub fn verify_dsa(public: &[u8], msg: &[u8], sig: &[u8]) -> bool {
    let Ok(pk) = EncodedVerifyingKey::<MlDsa65>::try_from(public) else { return false };
    let vk = DsaVk::<MlDsa65>::decode(&pk);
    let Ok(es) = EncodedSignature::<MlDsa65>::try_from(sig) else { return false };
    let Some(s) = DsaSig::<MlDsa65>::decode(&es) else { return false };
    vk.verify_with_context(msg, DSA_CTX, &s)
}
