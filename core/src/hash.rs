//! Hash helpers. Keccak-256 is used for everything a contract re-checks (it is the EVM's native hash);
//! SHAKE-256 is used to derive key material from the seed.
use sha3::{Digest, Keccak256};
use shake::Shake256;
use shake::digest::{ExtendableOutput, Update, XofReader};

pub type H256 = [u8; 32];

pub fn keccak(parts: &[&[u8]]) -> H256 {
    let mut h = Keccak256::new();
    for p in parts {
        Digest::update(&mut h, p);
    }
    let out = h.finalize();
    let mut r = [0u8; 32];
    r.copy_from_slice(&out);
    r
}

/// SHAKE-256 over a domain label and the inputs, expanded to `n` bytes.
pub fn shake(label: &str, parts: &[&[u8]], n: usize) -> Vec<u8> {
    let mut h = Shake256::default();
    h.update(b"vantyx/");
    h.update(label.as_bytes());
    h.update(&[0u8]);
    for p in parts {
        h.update(&(p.len() as u32).to_be_bytes());
        h.update(p);
    }
    let mut r = h.finalize_xof();
    let mut out = vec![0u8; n];
    r.read(&mut out);
    out
}

pub fn shake32(label: &str, parts: &[&[u8]]) -> H256 {
    let v = shake(label, parts, 32);
    let mut r = [0u8; 32];
    r.copy_from_slice(&v);
    r
}

/// A 32-byte ABI word for an unsigned integer.
pub fn word_u(v: u128) -> H256 {
    let mut w = [0u8; 32];
    w[16..].copy_from_slice(&v.to_be_bytes());
    w
}

/// A 32-byte ABI word for a 20-byte address.
pub fn word_addr(a: &[u8; 20]) -> H256 {
    let mut w = [0u8; 32];
    w[12..].copy_from_slice(a);
    w
}

pub fn parse_addr(s: &str) -> Result<[u8; 20], crate::Error> {
    let s = s.strip_prefix("0x").unwrap_or(s);
    let v = hex::decode(s).map_err(|_| crate::Error::Input(format!("not an address: {s}")))?;
    v.try_into().map_err(|_| crate::Error::Input("an address is 20 bytes".into()))
}

pub fn hex0x(b: &[u8]) -> String {
    format!("0x{}", hex::encode(b))
}

pub fn parse_h256(s: &str) -> Result<H256, crate::Error> {
    let s = s.strip_prefix("0x").unwrap_or(s);
    let v = hex::decode(s).map_err(|_| crate::Error::Input("not hex".into()))?;
    v.try_into().map_err(|_| crate::Error::Input("expected 32 bytes".into()))
}
