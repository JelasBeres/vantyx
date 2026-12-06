//! 2-of-3 Shamir backup of the 32-byte seed entropy over GF(256).
//! Each share is printed as 24 BIP-39 words plus its number (1, 2 or 3); any two give the seed back,
//! one alone says nothing about it.
use crate::{Error, Result};
use rand_core::{OsRng, RngCore};
use zeroize::Zeroizing;

fn mul(mut a: u8, mut b: u8) -> u8 {
    let mut p = 0u8;
    while b != 0 {
        if b & 1 != 0 {
            p ^= a;
        }
        let hi = a & 0x80;
        a <<= 1;
        if hi != 0 {
            a ^= 0x1b;
        }
        b >>= 1;
    }
    p
}

fn inv(a: u8) -> u8 {
    // a^254 = a^-1 in GF(256)
    let mut r = 1u8;
    let mut base = a;
    let mut e = 254u32;
    while e > 0 {
        if e & 1 == 1 {
            r = mul(r, base);
        }
        base = mul(base, base);
        e >>= 1;
    }
    r
}

#[derive(Clone)]
pub struct Share {
    pub x: u8,
    pub y: Zeroizing<[u8; 32]>,
}

impl Share {
    pub fn words(&self) -> Zeroizing<String> {
        let m = bip39::Mnemonic::from_entropy(self.y.as_ref()).expect("32 bytes");
        Zeroizing::new(format!("{} {}", self.x, m.words().collect::<Vec<_>>().join(" ")))
    }

    pub fn from_words(s: &str) -> Result<Share> {
        let mut it = s.split_whitespace();
        let x: u8 = it.next().and_then(|v| v.parse().ok()).filter(|v| (1..=3).contains(v)).ok_or_else(|| Error::Input("a share starts with its number 1, 2 or 3".into()))?;
        let rest = it.collect::<Vec<_>>().join(" ").to_lowercase();
        let m = bip39::Mnemonic::parse_normalized(&rest).map_err(|e| Error::Input(format!("share words: {e}")))?;
        let y: [u8; 32] = m.to_entropy().try_into().map_err(|_| Error::Input("a share has 24 words".into()))?;
        Ok(Share { x, y: Zeroizing::new(y) })
    }
}

pub fn split(secret: &[u8; 32]) -> [Share; 3] {
    let mut a = Zeroizing::new([0u8; 32]);
    OsRng.fill_bytes(a.as_mut());
    let mk = |x: u8| {
        let mut y = Zeroizing::new([0u8; 32]);
        for i in 0..32 {
            y[i] = secret[i] ^ mul(a[i], x);
        }
        Share { x, y }
    };
    [mk(1), mk(2), mk(3)]
}

pub fn combine(s1: &Share, s2: &Share) -> Result<Zeroizing<[u8; 32]>> {
    if s1.x == s2.x {
        return Err(Error::Input("use two different shares".into()));
    }
    // Lagrange at 0 for a line: secret = (y1*x2 - y2*x1) / (x2 - x1), in GF(256) minus is xor
    let d = inv(s1.x ^ s2.x);
    let mut out = Zeroizing::new([0u8; 32]);
    for i in 0..32 {
        out[i] = mul(mul(s1.y[i], s2.x) ^ mul(s2.y[i], s1.x), d);
    }
    Ok(out)
}
