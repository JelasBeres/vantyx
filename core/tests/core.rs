use vantyx_core::action::{action_hash, Action};
use vantyx_core::hash::keccak;
use vantyx_core::hashsig::{commitment, verify_strict, HashChain, Wots};
use vantyx_core::keys::{verify_dsa, Keys};
use vantyx_core::qr::{frames, Joiner};
use vantyx_core::seed::Seed;
use vantyx_core::shamir::{combine, split, Share};
use vantyx_core::vaultfile::{VaultFile, VaultState};

const VAULT: &str = "0x00000000000000000000000000000000000000aa";

#[test]
fn seed_words_round_trip_and_passphrase_changes_keys() {
    let s = Seed::generate();
    let w = s.words();
    assert_eq!(w.split(' ').count(), 24);
    let back = Seed::from_words(&w.to_uppercase()).unwrap();
    assert_eq!(back.entropy(), s.entropy());
    let a = Keys::derive(&s.master(""));
    let b = Keys::derive(&back.master(""));
    let decoy = Keys::derive(&s.master("decoy"));
    assert_eq!(a.identity(), b.identity(), "same words, same keys");
    assert_ne!(a.identity(), decoy.identity(), "a passphrase gives another vault");
    assert!(Seed::from_words("abandon abandon abandon").is_err());
}

#[test]
fn ml_dsa_and_slh_dsa_sign() {
    let k = Keys::derive(&Seed::generate().master(""));
    let msg = keccak(&[b"pay"]);
    let sig = k.sign_dsa(&msg).unwrap();
    assert_eq!(k.dsa_public().len(), 1952);
    assert_eq!(sig.len(), 3309);
    assert!(verify_dsa(&k.dsa_public(), &msg, &sig));
    assert!(!verify_dsa(&k.dsa_public(), &keccak(&[b"other"]), &sig));
    assert_eq!(k.kem_public().len(), 1184);
    assert_eq!(k.sign_slh(&msg).unwrap().len(), 7856);
}

#[test]
fn hash_chain_links() {
    let c = HashChain::new(&[7u8; 32], 64);
    let head = c.head();
    let p1 = c.preimage(1).unwrap();
    assert_eq!(keccak(&[&p1]), head);
    assert_eq!(keccak(&[&c.preimage(2).unwrap()]), p1);
    assert!(c.preimage(65).is_err());
    let ah = keccak(&[b"a"]);
    assert_ne!(commitment(&ah, &p1), commitment(&keccak(&[b"b"]), &p1));
}

#[test]
fn winternitz_signs_and_verifies() {
    let w = Wots::new(&[9u8; 32], 4);
    let root = w.root();
    let msg = keccak(&[b"action"]);
    let s = w.sign(3, &msg).unwrap();
    assert!(verify_strict(&root, &msg, &s));
    assert!(!verify_strict(&root, &keccak(&[b"forged"]), &s), "a signature does not carry to another message");
    let mut wrong_leaf = s.clone();
    wrong_leaf.leaf = 4;
    assert!(!verify_strict(&root, &msg, &wrong_leaf));
    assert!(w.sign(16, &msg).is_err(), "only 2^h one-time keys");
}

#[test]
fn shamir_two_of_three() {
    let secret = *Seed::generate().entropy();
    let sh = split(&secret);
    for (a, b) in [(0, 1), (0, 2), (1, 2), (2, 0)] {
        let s1 = Share::from_words(&sh[a].words()).unwrap();
        let s2 = Share::from_words(&sh[b].words()).unwrap();
        assert_eq!(*combine(&s1, &s2).unwrap(), secret);
    }
    assert!(combine(&sh[0], &sh[0]).is_err());
    assert_ne!(*sh[0].y, secret, "one share is not the secret");
}

#[test]
fn vault_file_real_and_duress_slots() {
    let real = VaultState { label: "main".into(), entropy: "11".repeat(32), ..Default::default() };
    let decoy = VaultState { label: "decoy".into(), entropy: "22".repeat(32), ..Default::default() };
    let f = VaultFile::create("correct horse battery", &real, Some(("pizza delivery 99", &decoy))).unwrap();
    let json = serde_json::to_string(&f).unwrap();
    let f: VaultFile = serde_json::from_str(&json).unwrap();
    assert_eq!(f.unlock("correct horse battery").unwrap().1.label, "main");
    assert_eq!(f.unlock("pizza delivery 99").unwrap().1.label, "decoy");
    assert!(f.unlock("wrong password!!").is_err());
    assert_eq!(f.slots[0].sealed.len(), f.slots[1].sealed.len(), "slots look alike");
    assert!(VaultFile::create("short", &real, None).is_err());
}

#[test]
fn animated_qr_any_order() {
    let payload: Vec<u8> = (0..5000u32).map(|i| (i * 31 % 251) as u8).collect();
    let fr = frames(&payload);
    assert!(fr.len() > 5);
    let mut j = Joiner::default();
    let mut out = None;
    for f in fr.iter().rev() {
        out = j.push(f).unwrap();
    }
    assert_eq!(out.unwrap(), payload);
}

#[test]
fn action_hash_is_bound_to_vault_nonce_and_chain() {
    let a = Action::Transfer { token: vantyx_core::USDG.into(), to: "0x9a3f00000000000000000000000000000000c21e".into(), amount: 500_000_000 };
    let h = action_hash(4663, VAULT, 0, &a).unwrap();
    assert_ne!(h, action_hash(4663, VAULT, 1, &a).unwrap());
    assert_ne!(h, action_hash(1, VAULT, 0, &a).unwrap());
    assert_eq!(a.describe(), "Send 500.000000 USDG to 0x9a3f00000000000000000000000000000000c21e");
}

fn deployed(mode: u8) -> (Keys, VaultState) {
    let k = Keys::derive(&[3u8; 64]);
    let st = VaultState { vault: VAULT.into(), mode, chain_len: 16, wots_height: 3, ..Default::default() };
    (k, st)
}

#[test]
fn genesis_is_signed_by_ml_dsa_and_names_the_guardian() {
    use vantyx_core::signer::{genesis, genesis_statement};
    let (k, st) = deployed(0);
    let g = genesis(&k, &st, 4663, Some("0x00000000000000000000000000000000000000bb"), Some("0x00000000000000000000000000000000000000cc")).unwrap();
    let stm = genesis_statement(&g).unwrap();
    assert_eq!(g.statement, vantyx_core::hash::hex0x(&stm));
    let h = |x: &str| hex::decode(x.trim_start_matches("0x")).unwrap();
    assert!(verify_dsa(&h(&g.ml_dsa_public), &stm, &h(&g.dsa_sig)));
    assert_eq!(h(&g.slh_sig).len(), 7856, "SLH-DSA-128s signature");
    assert_eq!(h(&g.ml_kem_public).len(), 1184, "ML-KEM-768 public key");
    // changing the cold address changes what was signed
    let mut forged = g.clone();
    forged.evacuate_to = "0x00000000000000000000000000000000000000dd".into();
    assert_ne!(genesis_statement(&forged).unwrap(), stm);
    assert!(genesis(&k, &st, 4663, Some("0x00000000000000000000000000000000000000bb"), None).is_err(), "guardian without a cold address");
}

#[test]
fn rotation_waits_for_the_chain_and_survives_a_restore() {
    use vantyx_core::signer::{rotate, sign, sync, ChainView};
    let (k, mut st) = deployed(0);
    let send = || Action::Transfer { token: VAULT.into(), to: VAULT.into(), amount: 1 };
    sign(&k, &mut st, 4663, send()).unwrap();
    let r = rotate(&k, &mut st, 4663).unwrap();
    assert!(r.slh_sig.is_some(), "rotations carry an SLH-DSA signature");
    assert_eq!(st.pending, "rotate");
    assert!(sign(&k, &mut st, 4663, send()).is_err(), "nothing is signed while the rotation waits");
    // the chain has not run the rotation yet: still waiting
    let view = |epoch, nonce, used| ChainView { vault: VAULT.into(), nonce, chain_used: used, next_leaf: 0, mode: 0, epoch };
    sync(&mut st, &view(0, 2, 2)).unwrap();
    assert_eq!(st.pending, "rotate");
    // confirmed: new epoch, fresh counters, signing works again with epoch-1 keys
    sync(&mut st, &view(1, 2, 0)).unwrap();
    assert_eq!((st.epoch, st.chain_used, st.pending.as_str()), (1, 0, ""));
    let a = sign(&k, &mut st, 4663, send()).unwrap();
    // a restore from the words starts at epoch 0; the first status moves it to the chain's epoch and the same link
    let mut restored = VaultState { vault: VAULT.into(), mode: 0, chain_len: 16, wots_height: 3, ..Default::default() };
    sync(&mut restored, &view(1, 2, 0)).unwrap();
    let b = sign(&k, &mut restored, 4663, send()).unwrap();
    assert_eq!(a.fast.unwrap().preimage, b.fast.unwrap().preimage, "same keys after a restore");
    assert!(sync(&mut st, &view(0, 9, 9)).is_err(), "an older epoch is refused");
}

#[test]
fn mode_switch_waits_for_the_chain() {
    use vantyx_core::signer::{sign, sync, ChainView};
    let (k, mut st) = deployed(0);
    sign(&k, &mut st, 4663, Action::SetMode { mode: 1 }).unwrap();
    assert_eq!(st.pending, "mode:1");
    assert!(sign(&k, &mut st, 4663, Action::Revoke { agent: VAULT.into() }).is_err());
    sync(&mut st, &ChainView { vault: VAULT.into(), nonce: 1, chain_used: 1, next_leaf: 0, mode: 1, epoch: 0 }).unwrap();
    assert_eq!((st.mode, st.pending.as_str()), (1, ""));
    let s = sign(&k, &mut st, 4663, Action::Revoke { agent: VAULT.into() }).unwrap();
    assert_eq!(s.mode, "strict");
}

#[test]
fn expiry_reads_as_a_date() {
    assert_eq!(vantyx_core::action::utc(0), "1970-01-01 00:00 UTC");
    assert_eq!(vantyx_core::action::utc(1_799_154_992), "2027-01-05 13:16 UTC");
    assert_eq!(vantyx_core::action::utc(951_782_400), "2000-02-29 00:00 UTC");
}
