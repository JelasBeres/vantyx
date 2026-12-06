//! Vantyx core: everything the offline vault does, with no network code at all.
//!
//! - `seed`      24-word BIP-39 seed; a passphrase gives a different (decoy) vault
//! - `keys`      SHAKE-256 derivation of ML-DSA-65, SLH-DSA-SHAKE-128s and ML-KEM-768 keys from the seed
//! - `hashsig`   the two on-chain authorisation modes, both hash-based (quantum-safe):
//!               fast   = hash chain with commit-reveal
//!               strict = Winternitz one-time signatures under a Merkle root, verified fully by the contract
//! - `action`    vault actions, encoded exactly as the contract hashes them
//! - `vaultfile` the encrypted vault file (Argon2id + XChaCha20-Poly1305) with a real and a duress slot
//! - `shamir`    2-of-3 backup shares of the seed
//! - `qr`        splitting a payload into animated-QR frames and joining them back
pub mod action;
pub mod hash;
pub mod hashsig;
pub mod keys;
pub mod qr;
pub mod seed;
pub mod shamir;
pub mod signer;
pub mod vaultfile;

#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error("{0}")]
    Input(String),
    #[error("wrong password or damaged vault file")]
    Unlock,
    #[error("{0}")]
    Exhausted(String),
    #[error("{0}")]
    Crypto(String),
}

pub type Result<T> = std::result::Result<T, Error>;

/// Robinhood Chain mainnet.
pub const CHAIN_ID: u64 = 4663;
/// USDG on Robinhood Chain (6 decimals).
pub const USDG: &str = "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168";
