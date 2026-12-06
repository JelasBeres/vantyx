//! The two on-chain authorisation modes. Both use only Keccak-256, so a quantum computer gains nothing against them
//! (Grover's algorithm only halves the 256-bit security), and the contract can check them with the EVM's own hash.
//!
//! FAST (hash chain, commit-reveal)
//!   h[N] = keccak(chain_seed), h[i] = keccak(h[i+1]); the contract stores the head h[0].
//!   Action k reveals h[k] (keccak(h[k]) == head). The preimage is bound to the action by first committing
//!   keccak(abi.encode(actionHash, h[k])) from an approved relayer, then revealing in a later block.
//!
//! STRICT (Winternitz + Merkle)
//!   2^H one-time keys (w = 16, 67 chains of 15 steps). Each signs one action hash; the contract recomputes the
//!   leaf from the signature, walks the Merkle path to the stored root and marks the leaf used.
use crate::hash::{keccak, H256};
use crate::{Error, Result};

// ---------- fast mode ----------

pub struct HashChain {
    seed: H256,
    pub len: u32,
}

impl HashChain {
    pub fn new(seed: &H256, len: u32) -> Self {
        HashChain { seed: *seed, len }
    }

    /// h[i] for 0 <= i <= len. h[0] is the head the contract starts with.
    pub fn element(&self, i: u32) -> H256 {
        assert!(i <= self.len);
        let mut v = keccak(&[b"vantyx/chain", &self.seed]);
        for _ in 0..(self.len - i) {
            v = keccak(&[&v]);
        }
        v
    }

    pub fn head(&self) -> H256 {
        self.element(0)
    }

    /// The preimage that authorises action number `k` (1-based: the first action reveals h[1]).
    pub fn preimage(&self, k: u32) -> Result<H256> {
        if k == 0 || k > self.len {
            return Err(Error::Exhausted(format!("the hash chain has {} links; rotate the vault keys", self.len)));
        }
        Ok(self.element(k))
    }
}

pub fn commitment(action_hash: &H256, preimage: &H256) -> H256 {
    keccak(&[action_hash, preimage])
}

// ---------- strict mode ----------

pub const W_CHAINS: usize = 67;
const W_MAX: u8 = 15;

fn f(x: &H256, leaf: u32, chain: u8, step: u8) -> H256 {
    keccak(&[x, &leaf.to_be_bytes(), &[chain], &[step]])
}

/// The 67 base-16 digits signed for a message: 64 for the hash, 3 for the checksum.
pub fn digits(msg: &H256) -> [u8; W_CHAINS] {
    let mut d = [0u8; W_CHAINS];
    let mut sum: u32 = 0;
    for i in 0..32 {
        d[2 * i] = msg[i] >> 4;
        d[2 * i + 1] = msg[i] & 15;
    }
    for v in d.iter().take(64) {
        sum += (W_MAX - v) as u32;
    }
    d[64] = ((sum >> 8) & 15) as u8;
    d[65] = ((sum >> 4) & 15) as u8;
    d[66] = (sum & 15) as u8;
    d
}

pub struct Wots {
    seed: H256,
    pub height: u8,
    leaves: Vec<H256>,
}

#[derive(Clone, Debug, serde::Serialize, serde::Deserialize)]
pub struct StrictSig {
    pub leaf: u32,
    pub sig: Vec<String>,
    pub path: Vec<String>,
}

impl Wots {
    /// Builds every leaf (2^height one-time public keys). Height 10 = 1024 actions, under a second on a laptop.
    pub fn new(seed: &H256, height: u8) -> Self {
        let n = 1u32 << height;
        let leaves = (0..n).map(|l| Self::leaf_of(seed, l)).collect();
        Wots { seed: *seed, height, leaves }
    }

    fn sk(seed: &H256, leaf: u32, chain: u8) -> H256 {
        keccak(&[b"vantyx/wots", seed, &leaf.to_be_bytes(), &[chain]])
    }

    fn walk(mut v: H256, leaf: u32, chain: u8, from: u8, to: u8) -> H256 {
        for s in from..to {
            v = f(&v, leaf, chain, s);
        }
        v
    }

    fn leaf_of(seed: &H256, leaf: u32) -> H256 {
        let mut ends = Vec::with_capacity(W_CHAINS * 32);
        for c in 0..W_CHAINS as u8 {
            ends.extend_from_slice(&Self::walk(Self::sk(seed, leaf, c), leaf, c, 0, W_MAX));
        }
        keccak(&[&ends])
    }

    pub fn capacity(&self) -> u32 {
        1u32 << self.height
    }

    pub fn root(&self) -> H256 {
        let mut level = self.leaves.clone();
        while level.len() > 1 {
            level = level.chunks(2).map(|p| keccak(&[&p[0], &p[1]])).collect();
        }
        level[0]
    }

    fn path(&self, leaf: u32) -> Vec<H256> {
        let mut out = Vec::new();
        let mut level = self.leaves.clone();
        let mut i = leaf as usize;
        while level.len() > 1 {
            out.push(level[i ^ 1]);
            level = level.chunks(2).map(|p| keccak(&[&p[0], &p[1]])).collect();
            i >>= 1;
        }
        out
    }

    pub fn sign(&self, leaf: u32, msg: &H256) -> Result<StrictSig> {
        if leaf >= self.capacity() {
            return Err(Error::Exhausted(format!("all {} one-time keys are used; rotate the vault keys", self.capacity())));
        }
        let d = digits(msg);
        let sig = (0..W_CHAINS)
            .map(|c| crate::hash::hex0x(&Self::walk(Self::sk(&self.seed, leaf, c as u8), leaf, c as u8, 0, d[c])))
            .collect();
        let path = self.path(leaf).iter().map(|h| crate::hash::hex0x(h)).collect();
        Ok(StrictSig { leaf, sig, path })
    }
}

/// What the contract does, in Rust (used by the tests and by the companion to pre-check before paying gas).
pub fn verify_strict(root: &H256, msg: &H256, s: &StrictSig) -> bool {
    if s.sig.len() != W_CHAINS {
        return false;
    }
    let d = digits(msg);
    let mut ends = Vec::with_capacity(W_CHAINS * 32);
    for c in 0..W_CHAINS {
        let Ok(v) = crate::hash::parse_h256(&s.sig[c]) else { return false };
        ends.extend_from_slice(&Wots::walk(v, s.leaf, c as u8, d[c], W_MAX));
    }
    let mut node = keccak(&[&ends]);
    let mut i = s.leaf;
    for p in &s.path {
        let Ok(p) = crate::hash::parse_h256(p) else { return false };
        node = if i & 1 == 0 { keccak(&[&node, &p]) } else { keccak(&[&p, &node]) };
        i >>= 1;
    }
    &node == root
}
