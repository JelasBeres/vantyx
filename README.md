<p align="center"><img src=".github/assets/banner.jpg" alt="Vantyx: offline keys, quantum-safe, agents on duty"></p>
<p align="center"><img src=".github/assets/mark.png" width="88" alt="Vantyx"></p>
<h1 align="center">Vantyx</h1>
<p align="center">An offline, post-quantum vault for USDG on Robinhood Chain, with online agents that can only spend what the vault allows.</p>
<p align="center">
  <a href="https://vantyxvault.com/#download"><img src="https://img.shields.io/badge/dynamic/json?url=https%3A%2F%2Fvantyxvault.com%2Fdownload%2Flatest.json&query=%24.version&prefix=v&label=Vantyx%20Vault&color=4c7fd0" alt="latest release"></a>
  <a href="https://www.npmjs.com/package/vantyx-cli"><img src="https://img.shields.io/npm/v/vantyx-cli?color=4c7fd0&label=vantyx-cli" alt="npm"></a>
  <img src="https://img.shields.io/badge/ML--DSA--65%20%C2%B7%20SLH--DSA--128s%20%C2%B7%20ML--KEM--768-NIST%20FIPS%20203%2F204%2F205-132a55" alt="NIST FIPS 203, 204, 205">
  <a href="https://x.com/vantyxvault"><img src="https://img.shields.io/badge/X-%40vantyxvault-111?logo=x" alt="X @vantyxvault"></a>
</p>
<p align="center"><a href="https://vantyxvault.com">vantyxvault.com</a> · <a href="https://vantyxvault.com/#download">download</a> · <a href="https://vantyxvault.com/try/">try it in your browser</a> · <a href="https://vantyxvault.com/#pricing">pricing</a> · <a href="https://x.com/vantyxvault">X</a></p>


```
 offline computer                         online computer                      Robinhood Chain (4663)
┌──────────────────────┐   animated QR   ┌───────────────────────┐   tx      ┌──────────────────────┐
│ Vantyx Vault (app/)  │ ──────────────▶ │ Companion (companion/)│ ────────▶ │ VantyxVault.sol      │
│ seed, PQ keys,       │                 │ relayer, agents,      │           │ checks hash-based    │
│ signs actions        │ ◀────────────── │ guardian, dashboard   │ ◀──────── │ proofs, allowances,  │
└──────────────────────┘   status QR     └───────────────────────┘   events  │ evacuate()           │
                                                                             └──────────────────────┘
```

| Folder | What it is | Tests |
|---|---|---|
| `core/` | Rust library: BIP-39 seed, SHAKE-256 key derivation, ML-DSA-65 / SLH-DSA-SHAKE-128s / ML-KEM-768, hash chain, Winternitz + Merkle signatures, sealed vault file with duress slot, 2-of-3 Shamir, animated-QR frames | `cargo test --release` (8) |
| `contracts/` | `VantyxVault.sol`: owner actions authorised by hash-based proofs, agent allowances, guardian evacuation | `forge test` (12, every proof made by the Rust signer through ffi) |
| `companion/` | Node service + dashboard: relays signed actions, deploys vaults, runs agents (scheduled, x402) and the guardian | `npm run e2e` (local anvil, full flow) |
| `app/` | Tauri desktop app for Windows, macOS (Apple Silicon + Intel) and Linux. No network permission. | built by `.github/workflows/release.yml` |

## How approvals reach the chain

The vault never holds an ECDSA key. Every owner action (send, allowance, guardian, mode, relayer, rotate) is hashed as

```
actionHash = keccak256(abi.encode(keccak256("VantyxAction(v1)"), chainid, vault, nonce, kind, keccak256(data)))
```

and authorised in the mode the owner picked. Both modes use only Keccak-256, so they stay secure against quantum computers.

- **Fast**: a hash chain `h[i] = keccak(h[i+1])`; the contract stores the head. An approved relayer commits `keccak(actionHash, h[k])`, and in a later block anyone reveals `h[k]`. Once a link checks, the link and the nonce are spent even if the action fails, so a revealed link can never be reused. 2,048 actions per key generation.
- **Strict**: a Winternitz one-time signature (w = 16, 67 chains) under a Merkle root of 1,024 keys, verified in full by the contract in one transaction. The signature travels as about 2.7 KB of calldata, so on Robinhood Chain it costs about 0.0016 ETH per action at today's L1 data price (measured on mainnet), against about 0.0003 ETH for a fast-mode commit and reveal.

The owner can switch modes and rotate to fresh keys (`Rotate`) from the same seed. ML-DSA-65 signs every action too; the contract stores `keccak256(ML-DSA public key)` as the vault's identity and the companion checks the signature before relaying.

Agents spend through `agentPay(to, amount, memo)` within a daily cap, a total cap, an expiry and an optional fixed recipient. The guardian can only call `evacuate()`, which sends everything to the address the vault fixed and cancels every allowance.

## Run it

```bash
# core + signer used by the contract tests
cd core && cargo test --release && cargo build --release
# contracts
cd ../contracts && forge test -vv
# companion (local end-to-end on anvil)
cd ../companion && npm ci && npm run abi && npm run e2e
# companion against Robinhood Chain
VANTYX_RELAYER_KEY=0x… VANTYX_GUARDIAN_KEY=0x… npm start     # http://127.0.0.1:5893
# desktop app (dev)
cd ../app && npm ci && npx tauri dev
```

The relayer and guardian keys are online keys that only pay gas; fund them with a little ETH on Robinhood Chain. They can't move vault funds: the relayer can only post commitments, and the guardian can only evacuate to the owner's own address.

## Release builds

Push a tag `v*`. `release.yml` builds the macOS universal app (`.dmg`), Windows (`.msi`, `.exe`) and Linux (`.deb`, `.rpm`, `.AppImage`), and uploads `SHA256SUMS`. Add the Apple signing secrets to sign and notarize the macOS build.

## Before real money

- The contracts have not had an external audit. Get one before holding meaningful funds.
- Fast mode: if a reveal transaction were seen but never mined, the revealed link could be used by an approved relayer that also had the link. Only add relayers you run.
- Strict mode is stateful: never restore an old vault file and sign without syncing first (the app's Sync page; counters only move forward, and the contract rejects a used one-time key).
- The duress slot hides a decoy vault, not the existence of the vault file itself.
