//! Vantyx Vault desktop app. All cryptography is in vantyx-core; this file only keeps the unlocked session in memory
//! and saves the sealed vault file. The app has no network permission (see tauri.conf.json CSP and capabilities).
use serde::Serialize;
use serde_json::{json, Value};
use std::path::PathBuf;
use std::sync::Mutex;
use tauri::{Manager, State};
use vantyx_core::{
    action::Action,
    keys::Keys,
    qr::{frames, Joiner},
    seed::Seed,
    shamir,
    signer::{self, ChainView, DEFAULT_CHAIN_LEN, DEFAULT_WOTS_HEIGHT},
    vaultfile::{VaultFile, VaultState},
    CHAIN_ID,
};
use zeroize::Zeroizing;

struct Session {
    password: Zeroizing<String>,
    slot: usize,
    state: VaultState,
    keys: Keys,
    seed: Seed,
}

#[derive(Default)]
struct App {
    pending: Mutex<Option<Seed>>,
    session: Mutex<Option<Session>>,
}

type R<T> = Result<T, String>;
fn err<E: ToString>(e: E) -> String {
    e.to_string()
}

fn vault_path(app: &tauri::AppHandle) -> R<PathBuf> {
    let dir = app.path().app_data_dir().map_err(err)?;
    std::fs::create_dir_all(&dir).map_err(err)?;
    Ok(dir.join("vault.vantyx.json"))
}

fn read_file(app: &tauri::AppHandle) -> R<VaultFile> {
    let p = vault_path(app)?;
    let s = std::fs::read_to_string(&p).map_err(|_| "no vault on this computer yet".to_string())?;
    serde_json::from_str(&s).map_err(|_| "the vault file is damaged".to_string())
}

/// Write to a temporary file, then rename, so a crash never leaves half a vault file.
fn write_file(app: &tauri::AppHandle, f: &VaultFile) -> R<()> {
    let p = vault_path(app)?;
    let tmp = p.with_extension("tmp");
    std::fs::write(&tmp, serde_json::to_vec_pretty(f).map_err(err)?).map_err(err)?;
    std::fs::rename(&tmp, &p).map_err(err)
}

fn save_session(app: &tauri::AppHandle, s: &Session) -> R<()> {
    let mut f = read_file(app)?;
    f.save_slot(s.slot, &s.password, &s.state).map_err(err)?;
    write_file(app, &f)
}

fn fingerprint(h: &[u8]) -> String {
    let x = hex::encode(&h[..8]).to_uppercase();
    format!("{}-{}-{}-{}", &x[0..4], &x[4..8], &x[8..12], &x[12..16])
}

#[derive(Serialize)]
struct Summary {
    label: String,
    vault: String,
    mode: u8,
    nonce: u64,
    chain_left: u32,
    keys_left: u32,
    epoch: u32,
    identity: String,
    fingerprint: String,
    chain_id: u64,
    /// "", "rotate" or "mode:N": what the vault is waiting for the chain to confirm.
    pending: String,
}

fn summary(s: &Session) -> Summary {
    let id = s.keys.identity();
    Summary {
        label: s.state.label.clone(),
        vault: s.state.vault.clone(),
        mode: s.state.mode,
        nonce: s.state.nonce,
        chain_left: s.state.chain_len.saturating_sub(s.state.chain_used),
        keys_left: (1u32 << s.state.wots_height).saturating_sub(s.state.next_leaf),
        epoch: s.state.epoch,
        identity: format!("0x{}", hex::encode(id)),
        fingerprint: fingerprint(&id),
        chain_id: CHAIN_ID,
        pending: s.state.pending.clone(),
    }
}

fn open_session(seed: Seed, st: VaultState, password: &str, slot: usize) -> Session {
    let keys = Keys::derive(&seed.master(""));
    Session { password: Zeroizing::new(password.to_string()), slot, state: st, keys, seed }
}

// ------------------------------------------------------------------ commands

#[tauri::command]
fn status(app: tauri::AppHandle, st: State<App>) -> R<Value> {
    Ok(json!({ "exists": vault_path(&app)?.exists(), "unlocked": st.session.lock().unwrap().is_some() }))
}

#[tauri::command]
fn new_seed(st: State<App>) -> R<String> {
    let s = Seed::generate();
    let w = s.words().to_string();
    *st.pending.lock().unwrap() = Some(s);
    Ok(w)
}

/// Restores return the identity fingerprint, so the owner can check it is the vault they meant (two shares from
/// different backups combine into a valid but different seed).
#[tauri::command]
fn restore_words(st: State<App>, words: String) -> R<String> {
    let seed = Seed::from_words(&words).map_err(err)?;
    let fp = fingerprint(&Keys::derive(&seed.master("")).identity());
    *st.pending.lock().unwrap() = Some(seed);
    Ok(fp)
}

#[tauri::command]
fn restore_shares(st: State<App>, a: String, b: String) -> R<String> {
    let e = shamir::combine(&shamir::Share::from_words(&a).map_err(err)?, &shamir::Share::from_words(&b).map_err(err)?).map_err(err)?;
    let seed = Seed::from_entropy(&e);
    let fp = fingerprint(&Keys::derive(&seed.master("")).identity());
    *st.pending.lock().unwrap() = Some(seed);
    Ok(fp)
}

#[tauri::command]
fn check_words(st: State<App>, answers: Vec<(usize, String)>) -> R<bool> {
    let g = st.pending.lock().unwrap();
    let s = g.as_ref().ok_or("no new seed")?;
    let words = s.words();
    let w: Vec<&str> = words.split(' ').collect();
    Ok(answers.iter().all(|(i, a)| w.get(*i).map(|x| x.eq_ignore_ascii_case(a.trim())).unwrap_or(false)))
}

/// Seals the pending seed into a new vault file. `duress`: a second password that opens a separate decoy vault.
#[tauri::command]
fn create(app: tauri::AppHandle, st: State<App>, password: String, duress: Option<String>, mode: u8, label: String) -> R<Summary> {
    if vault_path(&app)?.exists() {
        return Err("a vault already exists on this computer; unlock it instead".into());
    }
    if password.chars().count() < 10 {
        return Err("use a password of at least 10 characters".into());
    }
    if let Some(d) = duress.as_deref().filter(|d| !d.is_empty()) {
        if d.chars().count() < 10 {
            return Err("use a duress password of at least 10 characters".into());
        }
        if d == password {
            return Err("the duress password must be different from the real one".into());
        }
    }
    let seed = st.pending.lock().unwrap().take().ok_or("no seed to save")?;
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
    let base = |label: &str, e: &[u8; 32]| VaultState {
        label: label.into(),
        entropy: hex::encode(e),
        mode: mode.min(1),
        chain_len: DEFAULT_CHAIN_LEN,
        wots_height: DEFAULT_WOTS_HEIGHT,
        created: now,
        ..Default::default()
    };
    let real = base(if label.trim().is_empty() { "My vault" } else { label.trim() }, seed.entropy());
    let decoy_seed = Seed::generate();
    let decoy = base("My vault", decoy_seed.entropy());
    let f = match duress.as_deref().filter(|d| !d.is_empty()) {
        Some(d) => VaultFile::create(&password, &real, Some((d, &decoy))),
        None => VaultFile::create(&password, &real, None),
    }
    .map_err(err)?;
    write_file(&app, &f)?;
    let slot = f.unlock(&password).map_err(err)?.0;
    let s = open_session(seed, real, &password, slot);
    let out = summary(&s);
    *st.session.lock().unwrap() = Some(s);
    Ok(out)
}

#[tauri::command]
fn unlock(app: tauri::AppHandle, st: State<App>, password: String) -> R<Summary> {
    let f = read_file(&app)?;
    let (slot, vs) = f.unlock(&password).map_err(err)?;
    let e: [u8; 32] = hex::decode(&vs.entropy).map_err(err)?.try_into().map_err(|_| "bad vault")?;
    let s = open_session(Seed::from_entropy(&e), vs, &password, slot);
    let out = summary(&s);
    *st.session.lock().unwrap() = Some(s);
    Ok(out)
}

#[tauri::command]
fn lock(st: State<App>) {
    *st.session.lock().unwrap() = None;
    *st.pending.lock().unwrap() = None;
}

fn with<T>(st: &State<App>, f: impl FnOnce(&mut Session) -> R<T>) -> R<T> {
    let mut g = st.session.lock().unwrap();
    f(g.as_mut().ok_or("the vault is locked")?)
}

#[tauri::command]
fn session(st: State<App>) -> R<Summary> {
    with(&st, |s| Ok(summary(s)))
}

#[tauri::command]
fn set_contract(app: tauri::AppHandle, st: State<App>, address: String) -> R<Summary> {
    with(&st, |s| {
        vantyx_core::hash::parse_addr(&address).map_err(err)?;
        if !s.state.vault.is_empty() && !s.state.vault.eq_ignore_ascii_case(&address) && s.state.nonce > 0 {
            return Err("this vault already signed actions for another contract".into());
        }
        s.state.vault = address.trim().to_lowercase();
        save_session(&app, s)?;
        Ok(summary(s))
    })
}

/// The data the online companion needs to deploy the vault contract, as animated-QR frames. Signed with ML-DSA-65 and
/// SLH-DSA-128s, and naming the guardian and cold address, so the companion deploys exactly what was approved here.
#[tauri::command]
fn genesis(st: State<App>, guardian: Option<String>, evacuate_to: Option<String>) -> R<Value> {
    with(&st, |s| {
        let g = signer::genesis(&s.keys, &s.state, CHAIN_ID, guardian.as_deref(), evacuate_to.as_deref()).map_err(err)?;
        let mut v = serde_json::to_value(&g).map_err(err)?;
        v["type"] = "genesis".into();
        Ok(json!({ "genesis": g, "frames": frames(v.to_string().as_bytes()) }))
    })
}

/// Shows what will be signed, without signing (the confirm screen).
#[tauri::command]
fn describe(action: Value) -> R<String> {
    let a: Action = serde_json::from_value(action).map_err(err)?;
    a.data().map_err(err)?;
    Ok(a.describe())
}

/// Signs an action. The vault file is saved with the moved-on counters BEFORE the frames are returned,
/// so no one-time key or hash-chain link can be handed out twice.
#[tauri::command]
fn sign(app: tauri::AppHandle, st: State<App>, action: Value) -> R<Value> {
    let a: Action = serde_json::from_value(action).map_err(err)?;
    with(&st, |s| {
        let before = s.state.clone();
        let signed = signer::sign(&s.keys, &mut s.state, CHAIN_ID, a).map_err(err)?;
        if let Err(e) = save_session(&app, s) {
            s.state = before;
            return Err(format!("could not save the vault file, nothing was signed: {e}"));
        }
        let body = serde_json::to_vec(&signed).map_err(err)?;
        Ok(json!({ "description": signed.description, "nonce": signed.nonce, "mode": signed.mode, "frames": frames(&body), "summary": summary(s) }))
    })
}

#[tauri::command]
fn rotate(app: tauri::AppHandle, st: State<App>) -> R<Value> {
    with(&st, |s| {
        let before = s.state.clone();
        let signed = signer::rotate(&s.keys, &mut s.state, CHAIN_ID).map_err(err)?;
        if let Err(e) = save_session(&app, s) {
            s.state = before;
            return Err(e);
        }
        Ok(json!({ "description": signed.description, "frames": frames(&serde_json::to_vec(&signed).map_err(err)?), "summary": summary(s) }))
    })
}

/// Takes frames scanned from the companion: the vault's status (counters, mode, key epoch), normally encrypted to the
/// vault's ML-KEM-768 key. It also completes a pending rotation or mode switch.
#[tauri::command]
fn apply_frames(app: tauri::AppHandle, st: State<App>, frames_in: Vec<String>) -> R<Summary> {
    let mut j = Joiner::default();
    let mut data = None;
    for f in &frames_in {
        if let Some(d) = j.push(f).map_err(err)? {
            data = Some(d);
        }
    }
    let data = data.ok_or_else(|| format!("{} of {} frames scanned", j.progress().0, j.progress().1))?;
    let v: Value = serde_json::from_slice(&data).map_err(err)?;
    with(&st, |s| {
        let view: ChainView = match v["type"].as_str() {
            Some("sync-kem") => signer::open_sync(&s.keys, v["ct"].as_str().unwrap_or(""), v["nonce"].as_str().unwrap_or(""), v["sealed"].as_str().unwrap_or("")).map_err(err)?,
            Some("sync") => serde_json::from_value(v.clone()).map_err(err)?,
            _ => return Err("these frames are not a vault status".into()),
        };
        signer::sync(&mut s.state, &view).map_err(err)?;
        save_session(&app, s)?;
        Ok(summary(s))
    })
}

fn reauth(s: &Session, password: &str) -> R<()> {
    if s.password.as_str() != password {
        return Err("wrong password".into());
    }
    Ok(())
}

#[tauri::command]
fn reveal_words(st: State<App>, password: String) -> R<String> {
    with(&st, |s| {
        reauth(s, &password)?;
        Ok(s.seed.words().to_string())
    })
}

#[tauri::command]
fn backup_shares(st: State<App>, password: String) -> R<Vec<String>> {
    with(&st, |s| {
        reauth(s, &password)?;
        Ok(shamir::split(s.seed.entropy()).iter().map(|x| x.words().to_string()).collect())
    })
}

/// Saves the frames of a signed action as a text file in Downloads, for handing over on a USB stick instead of by
/// camera. The companion's "paste frames" box accepts the file's contents.
#[tauri::command]
fn save_frames(app: tauri::AppHandle, name: String, frames_out: Vec<String>) -> R<String> {
    let dir = app.path().download_dir().map_err(err)?;
    let safe: String = name.chars().map(|c| if c.is_ascii_alphanumeric() || c == '-' { c } else { '-' }).collect();
    let p = dir.join(format!("vantyx-{}.txt", safe.trim_matches('-')));
    std::fs::write(&p, frames_out.join("\n") + "\n").map_err(err)?;
    Ok(p.display().to_string())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .manage(App::default())
        .invoke_handler(tauri::generate_handler![
            status, new_seed, restore_words, restore_shares, check_words, create, unlock, lock, session, set_contract, genesis,
            describe, sign, rotate, apply_frames, reveal_words, backup_shares, save_frames
        ])
        .run(tauri::generate_context!())
        .expect("error while running Vantyx Vault");
}
