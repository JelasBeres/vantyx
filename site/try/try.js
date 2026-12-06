import { LIVE } from "./live.js";

const $ = (id) => document.getElementById(id);
const RPC = "https://rpc.mainnet.chain.robinhood.com";
const EXPLORER = "https://robinhoodchain.blockscout.com";
const USDG = "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168";
const HEIGHT = 10, LEN = 2048, CHAIN = 4663;
let words = null, signed = null;
const fp = (h) => h.slice(2, 18).toUpperCase().match(/.{4}/g).join("-");
const kv = (el, rows) => { el.innerHTML = rows.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join(""); el.hidden = false; };
const ok = (b) => (b ? '<span class="pass">pass</span>' : '<span class="fail">fail</span>');
const units = (s) => { const m = String(s).trim().match(/^(\d+)(?:\.(\d{0,6}))?$/); if (!m) throw new Error("amount like 12.50"); return (BigInt(m[1]) * 1000000n + BigInt((m[2] || "").padEnd(6, "0"))).toString(); };
const tick = () => new Promise((r) => setTimeout(r, 30));

async function rpc(method, params) {
  const r = await fetch(RPC, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
  const j = await r.json();
  if (j.error) throw new Error(j.error.message);
  return j.result;
}
const call = (to, data) => rpc("eth_call", [{ to, data }, "latest"]);
const word = (h) => BigInt(h.slice(0, 66));
const pad = (v) => BigInt(v).toString(16).padStart(64, "0");

// The vault code runs in a Web Worker; each call returns a promise. If the browser can't start a module worker,
// the same code runs on the page itself, and if WebAssembly is blocked the page says so instead of staying silent.
let seq = 1; const pending = new Map();
let markReady, markFail; const ready = new Promise((r, f) => { markReady = r; markFail = f; });
let direct = null; // main-thread fallback
async function useMainThread(reason) {
  if (direct) return;
  try {
    const m = await import("./pkg/vantyx_wasm.js");
    await m.default();
    direct = m; markReady();
  } catch (e) { markFail(new Error(`${reason}; on the page: ${e.message || e}`)); }
}
let worker = null;
try {
  worker = new Worker(new URL("./worker.js", import.meta.url), { type: "module" });
  worker.onmessage = (e) => {
    const { id, ok, value, error } = e.data;
    if (id === -1) { ok ? markReady() : useMainThread("worker could not load WebAssembly: " + error); return; }
    const p = pending.get(id); if (!p) return; pending.delete(id);
    ok ? p.res(value) : p.rej(new Error(error));
  };
  worker.onerror = (e) => { worker = null; useMainThread("worker failed: " + (e.message || "error")); };
} catch (e) { useMainThread("no module worker: " + e.message); }
setTimeout(() => { if (!direct && worker) { /* still loading after 15 s: try the page itself too */ useMainThread("worker slow"); } }, 15000);
const runVx = (fn, args) => direct ? Promise.resolve().then(() => direct[fn](...args))
  : new Promise((res, rej) => { const id = seq++; pending.set(id, { res, rej }); worker.postMessage({ id, fn, args }); });
const vx = new Proxy({}, { get: (_, fn) => (...args) => ready.then(() => runVx(fn, args)) });
ready.catch((e) => { $("mk").textContent = "Make a vault"; $("mk").disabled = true; $("mkInfo").innerHTML = `<span class="fail">This browser blocked the vault code</span> (${e.message}). Try a current Chrome, Edge, Firefox or Safari.`; });
$("mk").disabled = true; $("mk").textContent = "Loading the vault code…";
ready.then(() => { $("mk").disabled = false; $("mk").textContent = "Make a vault"; });

$("mk").onclick = async () => {
  $("mk").disabled = true; $("mk").textContent = "Working…";
  const t = performance.now();
  $("mkInfo").textContent = "Step 1 of 2: making 24 words from 256 random bits…";
  words = await vx.new_seed();
  $("words").innerHTML = words.split(" ").map((w) => `<li>${w}</li>`).join(""); $("words").hidden = false;
  $("mkInfo").textContent = "Step 2 of 2: deriving ML-DSA-65, ML-KEM-768 and SLH-DSA keys and 1,024 one-time keys…";
  const g = JSON.parse(await vx.genesis(words, 0, HEIGHT, LEN));
  kv($("gen"), [
    ["Identity fingerprint", fp(g.identity)],
    ["Identity (keccak of ML-DSA key)", g.identity],
    ["ML-DSA-65 public key", `${g.ml_dsa_public_bytes} bytes (FIPS 204)`],
    ["ML-KEM-768 public key", `${g.ml_kem_public_bytes} bytes (FIPS 203)`],
    ["SLH-DSA-SHAKE-128s key", `${g.slh_dsa_public_bytes} bytes (FIPS 205)`],
    ["Hash-chain head (fast)", g.chain_head],
    ["Winternitz root (strict)", g.wots_root],
  ]);
  $("mkInfo").textContent = `Done in ${Math.round(performance.now() - t)} ms, all inside this tab.`;
  $("mk").disabled = false; $("mk").textContent = "Make another";
  $("s2").classList.remove("off");
};

function action() {
  const a = $("addr").value.trim(), kind = $("kind").value;
  if (!/^0x[0-9a-fA-F]{40}$/.test(a)) throw new Error("the address must be 0x and 40 hex characters");
  if (kind === "transfer") return { kind, token: USDG, to: a, amount: units($("amt").value) };
  if (kind === "set_allowance") { const d = units($("amt").value); return { kind, agent: a, token: USDG, daily_cap: d, total_cap: (BigInt(d) * 10n).toString(), expiry: Math.floor(Date.now() / 1000) + 30 * 86400, recipient: "0x0000000000000000000000000000000000000000" }; }
  return { kind: "set_guardian", guardian: a, evacuate_to: LIVE.vault || a };
}

let qrT;
function play(frames) {
  clearInterval(qrT); let i = 0;
  const draw = () => {
    const q = qrcode(0, "M"); q.addData(frames[i], "Alphanumeric"); q.make();
    const cv = $("qr"), n = q.getModuleCount(), cell = Math.floor(cv.width / (n + 8)), off = Math.floor((cv.width - cell * n) / 2), c = cv.getContext("2d");
    c.fillStyle = "#fff"; c.fillRect(0, 0, cv.width, cv.height); c.fillStyle = "#0e1d3c";
    for (let r = 0; r < n; r++) for (let k = 0; k < n; k++) if (q.isDark(r, k)) c.fillRect(off + k * cell, off + r * cell, cell, cell);
    $("qrInfo").textContent = `Animated QR: frame ${i + 1} of ${frames.length}`; i = (i + 1) % frames.length;
  };
  draw(); qrT = setInterval(draw, 160); $("qrw").hidden = false;
}

$("sg").onclick = async () => {
  $("sgInfo").textContent = "";
  try {
    $("sg").disabled = true; $("sgInfo").textContent = "Signing… (ML-DSA-65 and the hash proof, then checking both)";
    const mode = Number($("mode").value), a = action();
    const vault = LIVE.vault || "0x0000000000000000000000000000000000000001";
    signed = JSON.parse(await vx.sign(words, mode, HEIGHT, LEN, BigInt(CHAIN), vault, 0n, 0, 0, JSON.stringify(a)));
    const rows = [
      ["You approve", signed.description],
      ["Action hash", signed.action_hash],
      ["ML-DSA-65 signature", `${(signed.identity_sig.length - 2) / 2} bytes, verified: ${ok(signed.checks.ml_dsa_65)}`],
    ];
    if (signed.fast) rows.push(["Hash-chain link #1", signed.fast.preimage], ["Commitment", signed.fast.commitment], ["keccak(link) = head", ok(signed.checks.hash_proof)]);
    else rows.push(["One-time key", `#${signed.strict.leaf} of 1,024`], ["Winternitz signature", `67 × 32 bytes + Merkle path of ${signed.strict.path.length}`], ["Verified like the contract does", ok(signed.checks.hash_proof)]);
    rows.push(["Payload", `${signed.bytes} bytes in ${signed.frames.length} QR frames`]);
    kv($("sig"), rows);
    play(signed.frames);
    $("tamper").hidden = !signed.strict; $("tamperOut").textContent = "";
    $("sgInfo").textContent = "";
    $("s3").classList.remove("off");
  } catch (e) { $("sgInfo").textContent = String(e.message || e); }
  $("sg").disabled = false;
};

$("tamper").onclick = async () => {
  const still = await vx.tamper_check(words, HEIGHT, LEN, JSON.stringify(signed));
  $("tamperOut").innerHTML = still ? '<span class="fail">Still verifies (this should not happen)</span>' : '<span class="pass">Rejected</span>: with one bit of the action changed, the signature no longer matches the root.';
};

$("cmp").onclick = async () => {
  if (!LIVE.vault) { $("cmpInfo").textContent = "The demo vault is not deployed yet."; return; }
  $("cmp").disabled = true; $("cmpInfo").textContent = "Reading the contract…";
  try {
    const a = action();
    const nonce = Number(word(await call(LIVE.vault, "0xaffed0e0")));
    const mine = JSON.parse(await vx.action_hash(BigInt(CHAIN), LIVE.vault, BigInt(nonce), JSON.stringify(a)));
    // actionHash(uint8,bytes)
    const data = mine.data.slice(2);
    const cd = "0x" + LIVE.sel_actionHash + pad(mine.kind) + pad(64) + pad(data.length / 2) + data.padEnd(Math.ceil(data.length / 64) * 64, "0");
    const theirs = (await call(LIVE.vault, cd)).slice(0, 66);
    kv($("cmpOut"), [["Contract", `<a href="${EXPLORER}/address/${LIVE.vault}" target="_blank" rel="noopener">${LIVE.vault}</a>`], ["Its next nonce", nonce], ["Your browser", mine.action_hash], ["The contract", theirs], ["Same hash", ok(mine.action_hash.toLowerCase() === theirs.toLowerCase())]]);
    $("cmpInfo").textContent = "";
  } catch (e) { $("cmpInfo").textContent = String(e.message || e); }
  $("cmp").disabled = false;
};

async function live() {
  if (!LIVE.vault) { kv($("live"), [["Status", "Deployment pending"]]); return; }
  try {
    const sel = LIVE.selectors;
    const [mode, nonce, chainUsed, nextLeaf, bal, guardian, evac, identity] = await Promise.all([
      call(LIVE.vault, sel.mode), call(LIVE.vault, sel.nonce), call(LIVE.vault, sel.chainUsed), call(LIVE.vault, sel.nextLeaf),
      call(USDG, "0x70a08231" + pad(LIVE.vault)), call(LIVE.vault, sel.guardian), call(LIVE.vault, sel.evacuateTo), call(LIVE.vault, sel.identity),
    ]);
    const usdg = word(bal);
    kv($("live"), [
      ["Contract", `<a href="${EXPLORER}/address/${LIVE.vault}" target="_blank" rel="noopener">${LIVE.vault}</a>`],
      ["Source code", `<a href="https://repo.sourcify.dev/4663/${LIVE.vault}" target="_blank" rel="noopener">verified on Sourcify (exact match)</a> · <a href="../holders/">full source for holders</a>`],
      ["Identity fingerprint", fp(identity)],
      ["Mode now", Number(word(mode)) === 0 ? "Fast" : "Strict"],
      ["Owner actions run", Number(word(nonce))],
      ["Hash-chain links used", Number(word(chainUsed))],
      ["One-time keys used", Number(word(nextLeaf))],
      ["USDG in the vault", `${usdg / 1000000n}.${(usdg % 1000000n).toString().padStart(6, "0")}`],
      ["Guardian", "0x" + guardian.slice(26)],
      ["Evacuates to", "0x" + evac.slice(26)],
    ]);
  } catch (e) { kv($("live"), [["Status", "Could not reach the chain: " + e.message]]); }
  $("txs").querySelector("tbody").innerHTML = LIVE.txs.map((t) => `<tr><td>${t.what}</td><td><a href="${EXPLORER}/tx/${t.hash}" target="_blank" rel="noopener">${t.hash.slice(0, 10)}…${t.hash.slice(-6)}</a></td></tr>`).join("");
}
live();
