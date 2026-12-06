// Vantyx Vault UI. Every secret operation happens in Rust (vantyx-core) through invoke(); this file only shows
// screens, collects input and plays the animated QR codes.
const T = window.__TAURI__;
const invoke = T ? T.core.invoke : previewInvoke; // outside the app: a preview with fake data, for design work only
const $ = (id) => document.getElementById(id);
const USDG = "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168";
const ZERO = "0x0000000000000000000000000000000000000000";
let S = null; // unlocked session summary

// ---------------------------------------------------------------- screens
const SCREENS = ["welcome", "create", "confirm", "restore", "setup", "unlock"];
function show(name) {
  SCREENS.forEach((s) => ($("v-" + s).hidden = s !== name));
  $("v-app").hidden = name !== "app";
  if (name === "unlock") setTimeout(() => $("uPw").focus(), 30);
}
document.querySelectorAll("[data-go]").forEach((b) => b.addEventListener("click", () => go(b.dataset.go, b.dataset.keep)));
async function go(name, keep) {
  if (name === "create" && !keep) { await newSeed(); $("restoredFp").hidden = true; }
  show(name);
}

async function boot() {
  const st = await invoke("status");
  if (st.unlocked) return enterApp(await invoke("session"));
  show(st.exists ? "unlock" : "welcome");
}

// ---------------------------------------------------------------- create / restore
let checkIdx = [];
async function newSeed() {
  const words = (await invoke("new_seed")).split(" ");
  $("words").innerHTML = words.map((w) => `<li>${w}</li>`).join("");
}
$("toConfirm").onclick = () => {
  const pool = [...Array(24).keys()];
  checkIdx = [];
  while (checkIdx.length < 3) checkIdx.push(pool.splice(Math.floor(crypto.getRandomValues(new Uint32Array(1))[0] / 2 ** 32 * pool.length), 1)[0]);
  checkIdx.sort((a, b) => a - b);
  $("checks").innerHTML = checkIdx.map((i) => `<label>Word ${i + 1}<input data-ci="${i}" autocomplete="off" spellcheck="false"></label>`).join("");
  $("checkErr").textContent = "";
  show("confirm");
};
$("checkBtn").onclick = async () => {
  const answers = [...document.querySelectorAll("[data-ci]")].map((i) => [Number(i.dataset.ci), i.value]);
  if (await invoke("check_words", { answers })) {
    $("words").innerHTML = "";
    show("setup");
  } else $("checkErr").textContent = "One of the words doesn't match. Check your paper.";
};
document.querySelectorAll("[data-rtab]").forEach((t) => (t.onclick = () => {
  document.querySelectorAll("[data-rtab]").forEach((x) => x.classList.toggle("on", x === t));
  document.querySelectorAll("[data-rpane]").forEach((p) => (p.hidden = p.dataset.rpane !== t.dataset.rtab));
}));
$("restoreBtn").onclick = async () => {
  $("restoreErr").textContent = "";
  try {
    const fp = !$("rWords").closest("[data-rpane]").hidden
      ? await invoke("restore_words", { words: $("rWords").value })
      : await invoke("restore_shares", { a: $("rS1").value, b: $("rS2").value });
    $("rWords").value = $("rS1").value = $("rS2").value = "";
    $("restoredFp").hidden = false;
    $("restoredFp").textContent = `Restored vault, identity fingerprint ${fp}. Check it matches your old vault (the companion shows it too) before you continue.`;
    show("setup");
  } catch (e) { $("restoreErr").textContent = e; }
};
$("setupBtn").onclick = async () => {
  const pw = $("sPw").value;
  $("setupErr").textContent = "";
  if (pw !== $("sPw2").value) return ($("setupErr").textContent = "The passwords don't match.");
  const btn = $("setupBtn");
  btn.disabled = true; btn.textContent = "Sealing… (this takes a few seconds)";
  try {
    const mode = Number(document.querySelector("[name=mode]:checked").value);
    const s = await invoke("create", { password: pw, duress: $("sDuress").value || null, mode, label: $("sLabel").value });
    $("sPw").value = $("sPw2").value = $("sDuress").value = "";
    enterApp(s);
  } catch (e) { $("setupErr").textContent = e; }
  btn.disabled = false; btn.textContent = "Create the vault";
};

// ---------------------------------------------------------------- unlock / lock
$("unlockForm").onsubmit = async (ev) => {
  ev.preventDefault();
  $("unlockErr").textContent = "";
  const b = ev.submitter || ev.target.querySelector("button");
  b.disabled = true; b.textContent = "Unlocking…";
  try {
    const s = await invoke("unlock", { password: $("uPw").value });
    $("uPw").value = "";
    enterApp(s);
  } catch (e) { $("unlockErr").textContent = e; }
  b.disabled = false; b.textContent = "Unlock";
};
async function lock() {
  stopCam(); stopQr();
  await invoke("lock");
  S = null;
  $("backupOut").innerHTML = "";
  show("unlock");
}
$("lockBtn").onclick = lock;
let idle;
const IDLE_MS = 5 * 60 * 1000;
["mousemove", "keydown", "click"].forEach((e) => addEventListener(e, () => { clearTimeout(idle); if (S) idle = setTimeout(lock, IDLE_MS); }));

// ---------------------------------------------------------------- unlocked
function enterApp(s) {
  S = s;
  show("app");
  render();
  page("home");
  clearTimeout(idle);
  idle = setTimeout(lock, IDLE_MS);
}
function render() {
  $("hLabel").textContent = S.label;
  $("hFp").textContent = S.fingerprint;
  $("hVault").textContent = S.vault || "not deployed yet";
  $("hMode").textContent = S.mode === 0 ? "Fast (hash chain)" : "Strict (one-time signatures)";
  $("hNonce").textContent = S.nonce;
  $("hLeft").textContent = S.mode === 0 ? `${S.chain_left} chain links` : `${S.keys_left} one-time keys`;
  $("deployBox").hidden = !!S.vault && S.nonce > 0;
  $("contractIn").value = S.vault || "";
  $("modeNow").textContent = `Now: ${S.mode === 0 ? "Fast" : "Strict"}. Switching signs one action in the current mode.`;
  const wait = S.pending === "rotate" ? "your key rotation" : S.pending ? "your switch to " + (S.pending === "mode:1" ? "strict" : "fast") + " mode" : "";
  $("pendingNote").hidden = !wait;
  $("pendingNote").textContent = wait ? `Waiting for the chain to confirm ${wait}. Once the companion has put it on chain, scan its status QR on the Sync page. Until then the vault signs nothing else.` : "";
}
document.querySelectorAll("[data-page]").forEach((b) => (b.onclick = () => page(b.dataset.page)));
function page(p) {
  document.querySelectorAll("[data-page]").forEach((b) => b.classList.toggle("on", b.dataset.page === p));
  document.querySelectorAll("[data-p]").forEach((s) => (s.hidden = s.dataset.p !== p));
  if (p !== "sync") stopCam();
}

$("contractBtn").onclick = async () => {
  try { S = await invoke("set_contract", { address: $("contractIn").value.trim() }); render(); } catch (e) { alertDlg("Can't save the address", e); }
};
$("showGenesis").onclick = async () => {
  const guardian = $("dGuard").value.trim(), cold = $("dCold").value.trim();
  if ((guardian && !isAddr(guardian)) || (cold && !isAddr(cold))) return alertDlg("Check the addresses", "The guardian and the cold address must be empty or 0x addresses (40 hex characters).");
  if (!!guardian !== !!cold) return alertDlg("Check the addresses", "Fill in both the guardian and the cold address, or leave both empty.");
  try {
    const g = await invoke("genesis", { guardian: guardian || null, evacuateTo: cold || null });
    openDlg({ title: "Deploy QR", text: `Identity ${S.fingerprint}`, note: `Signed with ML-DSA-65 and SLH-DSA-128s${guardian ? ", naming your guardian and cold address" : ""}. Let the companion scan until it says it has every frame (${g.frames.length}).`, frames: g.frames });
  } catch (e) { alertDlg("Can't make the deploy QR", e); }
};

// ---------------------------------------------------------------- building actions
const isAddr = (s) => /^0x[0-9a-fA-F]{40}$/.test(s.trim());
function units(s) {
  const m = String(s).trim().replace(/,/g, "").match(/^(\d+)(?:\.(\d{0,6}))?$/);
  if (!m) throw "Enter an amount like 12.50 (up to 6 decimals).";
  const v = BigInt(m[1]) * 1000000n + BigInt((m[2] || "").padEnd(6, "0"));
  if (v === 0n) throw "The amount must be more than 0.";
  return v.toString();
}
function need(id, label) {
  const v = $(id).value.trim();
  if (!isAddr(v)) throw `${label} must be a 0x address (40 hex characters).`;
  return v;
}
const BUILD = {
  transfer: () => ({ kind: "transfer", token: USDG, to: need("tTo", "To"), amount: units($("tAmt").value) }),
  allowance: () => {
    const days = Math.max(1, Math.min(3650, parseInt($("aDays").value || "30", 10)));
    const to = $("aTo").value.trim();
    if (to && !isAddr(to)) throw "Only to must be empty or a 0x address.";
    const daily = units($("aDaily").value), total = units($("aTotal").value);
    if (BigInt(daily) > BigInt(total)) throw "The daily limit can't be above the total.";
    return { kind: "set_allowance", agent: need("aAgent", "Agent address"), token: USDG, daily_cap: daily, total_cap: total, expiry: Math.floor(Date.now() / 1000) + days * 86400, recipient: to || ZERO };
  },
  revoke: () => ({ kind: "revoke", agent: need("aAgent", "Agent address") }),
  guardian: () => ({ kind: "set_guardian", guardian: need("gAddr", "Guardian address"), evacuate_to: need("gTo", "Evacuate to") }),
  mode: () => ({ kind: "set_mode", mode: S.mode === 0 ? 1 : 0 }),
  "relayer-add": () => ({ kind: "set_relayer", relayer: need("rAddr", "Relayer address"), allowed: true }),
  "relayer-remove": () => ({ kind: "set_relayer", relayer: need("rAddr", "Relayer address"), allowed: false }),
};
document.querySelectorAll("[data-review]").forEach((b) => (b.onclick = () => review(b.dataset.review)));
async function review(kind) {
  if (!S.vault) return alertDlg("Deploy first", "This vault has no contract address yet. Do the steps on the Overview page.");
  if (S.pending) return alertDlg("Waiting for the chain", $("pendingNote").textContent);
  let action;
  try { action = BUILD[kind](); } catch (e) { return alertDlg("Check the form", e); }
  let text;
  try { text = await invoke("describe", { action }); } catch (e) { return alertDlg("Check the form", e); }
  openDlg({
    title: "Approve this action?",
    text,
    note: `Action #${S.nonce} for contract ${S.vault}, ${S.mode === 0 ? "fast" : "strict"} mode. Signing uses up one approval even if you never show the QR.`,
    ok: "Sign",
    onOk: async () => {
      const r = await invoke("sign", { action });
      S = r.summary; render();
      return { frames: r.frames, text: r.description, note: "Show this to the companion. It plays in a loop until it has every frame." };
    },
  });
}
$("rotateBtn").onclick = () => !S.vault ? alertDlg("Deploy first", "Rotate keys after the vault is on chain.") : S.pending ? alertDlg("Waiting for the chain", $("pendingNote").textContent) : openDlg({
  title: "Rotate keys?", text: "Sign an action that replaces the hash chain and the one-time keys with fresh ones.", ok: "Sign",
  note: "After the companion confirms it on chain, scan its status QR on the Sync page.",
  onOk: async () => { const r = await invoke("rotate"); S = r.summary; render(); return { frames: r.frames, text: r.description, note: "Signed with ML-DSA-65 and SLH-DSA-128s. After the companion confirms it on chain, scan its status QR on the Sync page." }; },
});

// ---------------------------------------------------------------- dialog + animated QR
let qrTimer = null, curFrames = [];
function stopQr() { clearInterval(qrTimer); qrTimer = null; }
function drawQr(text) {
  const q = qrcode(0, "M");
  q.addData(text, /^[0-9A-Z $%*+\-./:]*$/.test(text) ? "Alphanumeric" : "Byte"); // frames are upper-case, so the denser mode fits
  q.make();
  const cv = $("qr"), n = q.getModuleCount(), m = 4, cell = Math.floor(cv.width / (n + 2 * m));
  const c = cv.getContext("2d");
  c.fillStyle = "#fff"; c.fillRect(0, 0, cv.width, cv.height);
  c.fillStyle = "#0e1d3c";
  const off = Math.floor((cv.width - cell * n) / 2);
  for (let r = 0; r < n; r++) for (let k = 0; k < n; k++) if (q.isDark(r, k)) c.fillRect(off + k * cell, off + r * cell, cell, cell);
}
function playFrames(frames) {
  stopQr();
  curFrames = frames;
  let i = 0;
  const step = () => { drawQr(frames[i]); $("qrInfo").textContent = `frame ${i + 1} of ${frames.length}`; i = (i + 1) % frames.length; };
  step();
  if (frames.length > 1) qrTimer = setInterval(step, 160);
  $("qrBox").hidden = false;
}
$("copyFrames").onclick = () => navigator.clipboard?.writeText(curFrames.join("\n"));
$("saveFrames").onclick = async () => {
  try { const p = await invoke("save_frames", { name: `${(S && S.label) || "vault"}-${Date.now()}`, framesOut: curFrames }); $("dNote").textContent = `Saved to ${p}. Paste its contents into the companion.`; }
  catch (e) { $("dErr").textContent = e; }
};
function openDlg({ title, text, note = "", ok, onOk, frames }) {
  $("dTitle").textContent = title; $("dText").textContent = text; $("dNote").textContent = note; $("dErr").textContent = "";
  $("qrBox").hidden = true; stopQr();
  $("dOk").hidden = !ok; $("dOk").textContent = ok || ""; $("dOk").disabled = false;
  $("dClose").textContent = ok ? "Cancel" : "Close";
  $("dOk").onclick = async () => {
    $("dOk").disabled = true;
    try {
      const r = await onOk();
      $("dTitle").textContent = "Signed";
      if (r.text) $("dText").textContent = r.text;
      $("dNote").textContent = r.note || "";
      $("dOk").hidden = true; $("dClose").textContent = "Done";
      playFrames(r.frames);
    } catch (e) { $("dErr").textContent = e; $("dOk").disabled = false; }
  };
  if (frames) playFrames(frames);
  $("dlg").showModal();
}
function alertDlg(title, text) { openDlg({ title, text: String(text) }); }
$("dClose").onclick = () => { stopQr(); $("dlg").close(); };
$("dlg").addEventListener("close", stopQr);

// ---------------------------------------------------------------- sync: camera scan of the companion's frames
let stream = null, scanTimer = null, seen = new Map();
function stopCam() { clearInterval(scanTimer); scanTimer = null; stream?.getTracks().forEach((t) => t.stop()); stream = null; $("camBtn").textContent = "Start camera"; $("scanProg").textContent = "Camera off"; }
$("camBtn").onclick = async () => {
  if (stream) return stopCam();
  $("syncErr").textContent = $("syncOk").textContent = "";
  try { stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" } }); }
  catch { $("syncErr").textContent = "No camera access. Paste the frames instead."; return; }
  const v = $("cam"), cv = $("camCv"), c = cv.getContext("2d", { willReadFrequently: true });
  v.srcObject = stream; await v.play();
  $("camBtn").textContent = "Stop"; seen = new Map();
  scanTimer = setInterval(async () => {
    if (!v.videoWidth) return;
    cv.width = v.videoWidth; cv.height = v.videoHeight; c.drawImage(v, 0, 0);
    const code = jsQR(c.getImageData(0, 0, cv.width, cv.height).data, cv.width, cv.height);
    if (!code || !code.data.startsWith("VX1/")) return;
    const [, i, n, crc] = code.data.split("/");
    if (seen.crc && seen.crc !== crc) seen = new Map(); // the companion switched to another payload: start over
    seen.crc = crc;
    seen.set(i, code.data);
    $("scanProg").textContent = `${seen.size} of ${n} frames`;
    if (seen.size === Number(n)) { const all = [...seen.values()]; stopCam(); applyFrames(all); }
  }, 120);
};
$("frBtn").onclick = () => applyFrames($("frIn").value.split(/\s+/).filter((x) => x.startsWith("VX1/")));
async function applyFrames(frames) {
  $("syncErr").textContent = $("syncOk").textContent = "";
  try { S = await invoke("apply_frames", { framesIn: frames }); render(); $("syncOk").textContent = `In step with the chain: action #${S.nonce} is next, keys of generation ${S.epoch}.`; $("frIn").value = ""; }
  catch (e) { $("syncErr").textContent = e; }
}

// ---------------------------------------------------------------- backup
$("sharesBtn").onclick = async () => {
  $("backupErr").textContent = "";
  try {
    const sh = await invoke("backup_shares", { password: $("bPw").value });
    $("bPw").value = "";
    $("backupOut").innerHTML = `<div class="shares">${sh.map((s, i) => `<div class="share"><b>Share ${i + 1} of 3</b><br>${s}</div>`).join("")}</div><p class="muted small">Write each share on its own paper. Any two restore the vault.</p>`;
  } catch (e) { $("backupErr").textContent = e; }
};
$("wordsBtn").onclick = async () => {
  $("backupErr").textContent = "";
  try {
    const w = await invoke("reveal_words", { password: $("bPw").value });
    $("bPw").value = "";
    $("backupOut").innerHTML = `<ol class="words">${w.split(" ").map((x) => `<li>${x}</li>`).join("")}</ol>`;
  } catch (e) { $("backupErr").textContent = e; }
};
$("hideBackup").onclick = () => ($("backupOut").innerHTML = "");

// ---------------------------------------------------------------- preview (only outside the app, fake data)
function previewInvoke(cmd, a = {}) {
  const fake = { label: "My vault", vault: "", mode: 0, nonce: 0, chain_left: 2048, keys_left: 1024, epoch: 0, identity: "0x", fingerprint: "PREV-IEW0-ONLY-DATA", chain_id: 4663, pending: "" };
  const W = "preview only these are not real seed words use the installed app to make a real vault please thanks ok".split(" ");
  const r = {
    status: { exists: new URLSearchParams(location.search).has("exists"), unlocked: false },
    new_seed: W.slice(0, 24).join(" "), check_words: true, create: fake, unlock: fake, session: fake,
    set_contract: { ...fake, vault: a.address }, genesis: { frames: ["VX1/1/2/00000000/PREVIEW", "VX1/2/2/00000000/ONLY"] },
    describe: "Preview: " + JSON.stringify(a.action || {}), lock: null,
    sign: { description: "Preview signature", frames: ["VX1/1/1/00000000/PREVIEW"], summary: { ...fake, nonce: 1 } },
  }[cmd];
  return new Promise((ok, no) => (r === undefined ? no(`${cmd} is not available in the preview`) : ok(r)));
}

boot();
