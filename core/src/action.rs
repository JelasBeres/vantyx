//! Vault actions, hashed exactly as `VantyxVault.sol` hashes them:
//!   actionHash = keccak256(abi.encode(TAG, chainid, vault, nonce, kind, keccak256(data)))
//!   data       = abi.encode(...the action's arguments...)
use crate::hash::{hex0x, keccak, parse_addr, word_addr, word_u, H256};
use crate::Result;
use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Action {
    /// Send `amount` (token units) of `token` to `to`.
    Transfer { token: String, to: String, #[serde(with = "amount")] amount: u128 },
    /// Let an online agent spend up to `daily_cap` per UTC day and `total_cap` overall until `expiry` (unix seconds).
    /// `recipient` = 0x000…0 allows any recipient.
    SetAllowance {
        agent: String,
        token: String,
        #[serde(with = "amount")]
        daily_cap: u128,
        #[serde(with = "amount")]
        total_cap: u128,
        expiry: u64,
        recipient: String,
    },
    Revoke { agent: String },
    /// The guardian may only call evacuate(), which sends everything to `evacuate_to` (fixed here, by the vault).
    SetGuardian { guardian: String, evacuate_to: String },
    /// 0 = fast (hash chain), 1 = strict (Winternitz).
    SetMode { mode: u8 },
    /// Approve or remove a relayer that may submit fast-mode commitments.
    SetRelayer { relayer: String, allowed: bool },
    /// Start fresh keys when the chain or the one-time keys run out.
    Rotate { chain_head: String, chain_len: u32, wots_root: String },
}

impl Action {
    pub fn kind(&self) -> u8 {
        match self {
            Action::Transfer { .. } => 1,
            Action::SetAllowance { .. } => 2,
            Action::Revoke { .. } => 3,
            Action::SetGuardian { .. } => 4,
            Action::SetMode { .. } => 5,
            Action::SetRelayer { .. } => 6,
            Action::Rotate { .. } => 7,
        }
    }

    /// abi.encode of the arguments (all static types, so it is just the 32-byte words in order).
    pub fn data(&self) -> Result<Vec<u8>> {
        let mut w: Vec<H256> = Vec::new();
        match self {
            Action::Transfer { token, to, amount } => {
                w.push(word_addr(&parse_addr(token)?));
                w.push(word_addr(&parse_addr(to)?));
                w.push(word_u(*amount));
            }
            Action::SetAllowance { agent, token, daily_cap, total_cap, expiry, recipient } => {
                w.push(word_addr(&parse_addr(agent)?));
                w.push(word_addr(&parse_addr(token)?));
                w.push(word_u(*daily_cap));
                w.push(word_u(*total_cap));
                w.push(word_u(*expiry as u128));
                w.push(word_addr(&parse_addr(recipient)?));
            }
            Action::Revoke { agent } => w.push(word_addr(&parse_addr(agent)?)),
            Action::SetGuardian { guardian, evacuate_to } => {
                w.push(word_addr(&parse_addr(guardian)?));
                w.push(word_addr(&parse_addr(evacuate_to)?));
            }
            Action::SetMode { mode } => w.push(word_u(*mode as u128)),
            Action::SetRelayer { relayer, allowed } => {
                w.push(word_addr(&parse_addr(relayer)?));
                w.push(word_u(*allowed as u128));
            }
            Action::Rotate { chain_head, chain_len, wots_root } => {
                w.push(crate::hash::parse_h256(chain_head)?);
                w.push(word_u(*chain_len as u128));
                w.push(crate::hash::parse_h256(wots_root)?);
            }
        }
        Ok(w.concat())
    }

    /// One line a person can read before approving, shown on the offline screen.
    pub fn describe(&self) -> String {
        let usd = |v: &u128| format!("{}.{:06}", v / 1_000_000, v % 1_000_000);
        match self {
            Action::Transfer { to, amount, .. } => format!("Send {} USDG to {to}", usd(amount)),
            Action::SetAllowance { agent, daily_cap, total_cap, expiry, recipient, .. } => format!(
                "Let agent {agent} spend up to {}/day, {} in total, until {}{}",
                usd(daily_cap),
                usd(total_cap),
                utc(*expiry),
                if recipient.trim_start_matches("0x").chars().all(|c| c == '0') { String::new() } else { format!(", only to {recipient}") }
            ),
            Action::Revoke { agent } => format!("Revoke agent {agent}"),
            Action::SetGuardian { guardian, evacuate_to } => format!("Guardian {guardian} may evacuate everything to {evacuate_to}"),
            Action::SetMode { mode } => format!("Switch to {} mode", if *mode == 0 { "fast" } else { "strict" }),
            Action::SetRelayer { relayer, allowed } => format!("{} relayer {relayer}", if *allowed { "Approve" } else { "Remove" }),
            Action::Rotate { chain_len, .. } => format!("Rotate to fresh keys ({chain_len}-link chain)"),
        }
    }
}

/// Unix seconds as "2026-12-31 23:59 UTC" (no time-zone data needed, so the offline app stays dependency-free).
pub fn utc(t: u64) -> String {
    let (d, s) = ((t / 86_400) as i64, t % 86_400);
    let z = d + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = yoe + era * 400 + if month <= 2 { 1 } else { 0 };
    format!("{year:04}-{month:02}-{day:02} {:02}:{:02} UTC", s / 3600, (s % 3600) / 60)
}

pub fn tag() -> H256 {
    keccak(&[b"VantyxAction(v1)"])
}

pub fn action_hash(chain_id: u64, vault: &str, nonce: u64, a: &Action) -> Result<H256> {
    let data = a.data()?;
    let words = [tag(), word_u(chain_id as u128), word_addr(&parse_addr(vault)?), word_u(nonce as u128), word_u(a.kind() as u128), keccak(&[&data])];
    Ok(keccak(&[&words.concat()]))
}

/// Everything the online side needs to put a signed action on chain, plus the ML-DSA identity signature.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Signed {
    pub v: u8,
    pub chain: u64,
    pub vault: String,
    pub nonce: u64,
    pub action: Action,
    pub kind: u8,
    pub data: String,
    pub action_hash: String,
    pub mode: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fast: Option<FastAuth>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub strict: Option<crate::hashsig::StrictSig>,
    /// ML-DSA-65 signature over the action hash; checked off chain against the vault's registered identity.
    pub identity_sig: String,
    /// SLH-DSA-128s signature over the action hash, on key rotations only (checked by the companion before relaying).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub slh_sig: Option<String>,
    pub description: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct FastAuth {
    pub index: u32,
    pub preimage: String,
    pub commitment: String,
}

pub fn hexs(b: &[u8]) -> String {
    hex0x(b)
}

/// Token amounts travel as decimal strings ("500000000"), so JavaScript never rounds them; plain numbers are accepted too.
mod amount {
    use serde::{de, Deserialize, Deserializer, Serializer};
    pub fn serialize<S: Serializer>(v: &u128, s: S) -> Result<S::Ok, S::Error> {
        s.serialize_str(&v.to_string())
    }
    #[derive(Deserialize)]
    #[serde(untagged)]
    enum N {
        S(String),
        U(u64),
    }
    pub fn deserialize<'de, D: Deserializer<'de>>(d: D) -> Result<u128, D::Error> {
        match N::deserialize(d)? {
            N::S(s) => s.trim().parse::<u128>().map_err(|_| de::Error::custom("amount must be a whole number of token units")),
            N::U(u) => Ok(u as u128),
        }
    }
}
