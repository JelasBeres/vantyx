//! Developer tool: produces genesis data and signed actions from a TEST seed given as hex, so the Solidity tests
//! can check the contract against the real Rust signer. Never use it with a real seed (the seed is on the command line).
//!
//!   vantyx-dev genesis <entropy-hex> <mode> <wots-height> <chain-len> [guardian] [evacuate-to]
//!   vantyx-dev open-sync <entropy-hex> < sync-frames.txt   (decrypts an ML-KEM status QR, prints the view)
//!   vantyx-dev sign    <entropy-hex> <mode> <wots-height> <chain-len> <vault> <nonce> <chain-used> <next-leaf> <epoch> <action-json>
//!   vantyx-dev frames  < payload.json
//!   vantyx-dev rotate  <entropy-hex> <mode> <wots-height> <chain-len> <vault> <nonce> <chain-used> <next-leaf> <epoch>
use vantyx_core::{action::Action, keys::Keys, seed::Seed, signer, vaultfile::VaultState, CHAIN_ID};

fn main() {
    let a: Vec<String> = std::env::args().collect();
    if let Err(e) = run(&a) {
        eprintln!("error: {e}");
        std::process::exit(1);
    }
}

fn run(a: &[String]) -> Result<(), String> {
    let cmd = a.get(1).ok_or("usage: genesis | sign | rotate | frames")?;
    if cmd == "frames" {
        // stdin JSON -> animated-QR frames, one per line (what the app shows)
        let mut s = String::new();
        std::io::Read::read_to_string(&mut std::io::stdin(), &mut s).map_err(|e| e.to_string())?;
        for f in vantyx_core::qr::frames(s.trim().as_bytes()) {
            println!("{f}");
        }
        return Ok(());
    }
    let ent: [u8; 32] = hex::decode(a.get(2).ok_or("entropy")?.trim_start_matches("0x")).map_err(|e| e.to_string())?.try_into().map_err(|_| "32 bytes")?;
    let keys = Keys::derive(&Seed::from_entropy(&ent).master(""));
    if cmd == "open-sync" {
        let mut s = String::new();
        std::io::Read::read_to_string(&mut std::io::stdin(), &mut s).map_err(|e| e.to_string())?;
        let mut j = vantyx_core::qr::Joiner::default();
        let mut data = None;
        for f in s.lines().filter(|l| !l.trim().is_empty()) {
            if let Some(d) = j.push(f.trim()).map_err(|e| e.to_string())? {
                data = Some(d);
            }
        }
        let v: serde_json::Value = serde_json::from_slice(&data.ok_or("incomplete frames")?).map_err(|e| e.to_string())?;
        let view = signer::open_sync(&keys, v["ct"].as_str().unwrap_or(""), v["nonce"].as_str().unwrap_or(""), v["sealed"].as_str().unwrap_or("")).map_err(|e| e.to_string())?;
        println!("{}", serde_json::to_string(&view).unwrap());
        return Ok(());
    }
    let num = |i: usize| -> Result<u64, String> { a.get(i).ok_or(format!("arg {i}"))?.parse::<u64>().map_err(|e| e.to_string()) };
    let mut st = VaultState { mode: num(3)? as u8, wots_height: num(4)? as u8, chain_len: num(5)? as u32, ..Default::default() };
    let chain_id = std::env::var("VANTYX_CHAIN_ID").ok().and_then(|v| v.parse().ok()).unwrap_or(CHAIN_ID);
    let out = match cmd.as_str() {
        "genesis" => serde_json::to_value(signer::genesis(&keys, &st, chain_id, a.get(6).map(|s| s.as_str()), a.get(7).map(|s| s.as_str())).map_err(|e| e.to_string())?).unwrap(),
        "sign" | "rotate" => {
            st.vault = a.get(6).ok_or("vault")?.clone();
            st.nonce = num(7)?;
            st.chain_used = num(8)? as u32;
            st.next_leaf = num(9)? as u32;
            st.epoch = num(10)? as u32;
            let s = if cmd == "sign" {
                let action: Action = serde_json::from_str(a.get(11).ok_or("action json")?).map_err(|e| e.to_string())?;
                signer::sign(&keys, &mut st, chain_id, action)
            } else {
                signer::rotate(&keys, &mut st, chain_id)
            }
            .map_err(|e| e.to_string())?;
            let mut v = serde_json::to_value(&s).unwrap();
            // flat fields for Foundry's JSON cheatcodes
            if let Some(f) = &s.fast {
                v["preimage"] = f.preimage.clone().into();
                v["commitment"] = f.commitment.clone().into();
            }
            if let Some(x) = &s.strict {
                v["leaf"] = x.leaf.into();
                v["sig"] = x.sig.clone().into();
                v["path"] = x.path.clone().into();
            }
            v
        }
        _ => return Err("usage: genesis | sign | rotate".into()),
    };
    println!("{}", out);
    Ok(())
}
