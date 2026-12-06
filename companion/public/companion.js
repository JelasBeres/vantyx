import { Joiner } from "./frames.js";
const $ = (id) => document.getElementById(id);
const api = async (path, body, method = body ? "POST" : "GET") => {
  const r = await fetch(path, { method, headers: { "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json();
  if (!r.ok) throw new Error(j.error || r.statusText);
  return j;
};
const usd = (u) => { const v = BigInt(u || 0); return `${v / 1000000n}.${(v % 1000000n).toString().padStart(6, "0").replace(/0{1,4}$/, "")}`; };
const units = (s) => { const m = String(s).trim().match(/^(\d+)(?:\.(\d{0,6}))?$/); if (!m) throw new Error("amount like 12.50"); return (BigInt(m[1]) * 1000000n + BigInt((m[2] || "").padEnd(6, "0"))).toString(); };
const fp = (id) => id.slice(2, 18).toUpperCase().match(/.{4}/g).join("-");
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
let CFG = {}, VAULT = localStorage.getItem("vantyx.vault") || "";

document.querySelectorAll("[data-page]").forEach((b) => (b.onclick = () => {
  document.querySelectorAll("[data-page]").forEach((x) => x.classList.toggle("on", x === b));
  document.querySelectorAll("[data-p]").forEach((s) => (s.hidden = s.dataset.p !== b.dataset.page));
  if (b.dataset.page !== "scan") stopCam();
  if (b.dataset.page === "agents") loadAgents();
  if (b.dataset.page === "vault" && $("vAddr").value) loadVault();
  if (b.dataset.page === "guardian") loadGuardian();
}));

async function header() {
  try {
    CFG = await api("/api/config");
    $("hdr").innerHTML = `<span>chain <b>${CFG.chainId}</b></span><span>block <b>${CFG.block}</b></span><span>relayer <b>${CFG.relayer || "not set"}</b></span><span>guardian <b>${CFG.guardian || "not set"}</b></span>`;
    $("gGuard").textContent = CFG.guardian || "(no guardian key set in this companion)";
  } catch (e) { $("hdr").textContent = "companion API not reachable: " + e.message; }
}

// ---------------------------------------------------------------- vault
$("vAddr").value = VAULT;
$("vLoad").onclick = loadVault;
async function loadVault() {
  $("vErr").textContent = "";
  const a = $("vAddr").value.trim();
  try {
    const s = await api(`/api/vault/${a}`);
    VAULT = a; localStorage.setItem("vantyx.vault", a);
    const card = (k, v, cls = "") => `<div class="card"><span class="k">${k}</span><span class="v ${cls}">${v}</span></div>`;
    $("vCards").innerHTML = card("USDG balance", usd(s.usdg)) + card("Identity fingerprint", fp(s.identity), "mono") + card("Mode", s.mode === 0 ? "Fast" : "Strict")
      + card("Next action", "#" + s.nonce) + card("Approvals left", s.mode === 0 ? `${s.chainLeft} chain links` : `${s.oneTimeKeysLeft} one-time keys`)
      + card("Evacuates to", esc(s.evacuateTo), "mono small");
    $("vCards").hidden = false;
  } catch (e) { $("vErr").textContent = e.message; }
}
$("vSync").onclick = async () => {
  try { const r = await api(`/api/vault/${$("vAddr").value.trim()}/sync`); play(r.frames); $("dlg").showModal(); } catch (e) { $("vErr").textContent = e.message; }
};
let qrT;
function play(frames) {
  clearInterval(qrT);
  let i = 0;
  const draw = () => {
    const q = qrcode(0, "M"); q.addData(frames[i], "Alphanumeric"); q.make();
    const cv = $("qr"), n = q.getModuleCount(), cell = Math.floor(cv.width / (n + 8)), off = Math.floor((cv.width - cell * n) / 2), c = cv.getContext("2d");
    c.fillStyle = "#fff"; c.fillRect(0, 0, cv.width, cv.height); c.fillStyle = "#0e1d3c";
    for (let r = 0; r < n; r++) for (let k = 0; k < n; k++) if (q.isDark(r, k)) c.fillRect(off + k * cell, off + r * cell, cell, cell);
    $("qrInfo").textContent = `frame ${i + 1} of ${frames.length}`; i = (i + 1) % frames.length;
  };
  draw(); if (frames.length > 1) qrT = setInterval(draw, 160);
  $("copyFrames").onclick = () => navigator.clipboard.writeText(frames.join("\n"));
}
$("dClose").onclick = () => { clearInterval(qrT); $("dlg").close(); };

// ---------------------------------------------------------------- scan
let stream, scanT, seen = new Map(), payload = null, rawFrames = [];
function stopCam() { clearInterval(scanT); stream?.getTracks().forEach((t) => t.stop()); stream = null; $("camBtn").textContent = "Start camera"; }
$("camBtn").onclick = async () => {
  if (stream) return stopCam();
  $("scanErr").textContent = "";
  try { stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" } }); } catch { $("scanErr").textContent = "No camera access. Paste the frames instead."; return; }
  const v = $("cam"), cv = $("camCv"), c = cv.getContext("2d", { willReadFrequently: true });
  v.srcObject = stream; await v.play(); $("camBtn").textContent = "Stop"; seen = new Map();
  scanT = setInterval(() => {
    if (!v.videoWidth) return;
    cv.width = v.videoWidth; cv.height = v.videoHeight; c.drawImage(v, 0, 0);
    const code = jsQR(c.getImageData(0, 0, cv.width, cv.height).data, cv.width, cv.height);
    if (!code || !code.data.startsWith("VX1/")) return;
    const [, i, n] = code.data.split("/"); seen.set(i, code.data);
    $("scanProg").textContent = `${seen.size} of ${n} frames`;
    if (seen.size === Number(n)) { stopCam(); read([...seen.values()]); }
  }, 100);
};
$("frBtn").onclick = () => read($("frIn").value.split(/\s+/).filter((x) => x.startsWith("VX1/")));
function read(frames) {
  $("scanErr").textContent = ""; $("genesisBox").hidden = $("actionBox").hidden = true; $("gOk").textContent = $("aOk").textContent = "";
  try {
    const j = new Joiner(); let data = null;
    for (const f of frames) data = j.push(f) || data;
    if (!data) throw new Error(`only ${j.progress().join(" of ")} frames`);
    payload = JSON.parse(new TextDecoder().decode(data)); rawFrames = frames;
    if (payload.type === "genesis") {
      $("gFp").textContent = fp(payload.identity); $("genesisBox").hidden = false;
      const zero = /^0x0{40}$/i.test(payload.guardian || "");
      $("gFixed").textContent = !payload.dsa_sig ? "This deploy QR comes from an older Vantyx Vault. Update the app and show it again."
        : zero ? "No guardian in this genesis. You can add one later from the vault app (Guardian page)."
        : `Guardian ${payload.guardian}, evacuating to ${payload.evacuate_to}. Fixed by the vault's signature.`;
    }
    else if (payload.action_hash) {
      $("aDesc").textContent = payload.description;
      $("aMeta").textContent = `Action #${payload.nonce} · ${payload.mode} mode · vault ${payload.vault}`;
      $("actionBox").hidden = false;
    } else throw new Error("not something this companion knows");
  } catch (e) { $("scanErr").textContent = e.message; }
}
$("gDeploy").onclick = async () => {
  $("gDeploy").disabled = true; $("gOk").textContent = "Deploying…";
  try {
    const r = await api("/api/deploy", { genesis: payload });
    $("gOk").textContent = `Deployed at ${r.vault}. Type this address into the vault app.`;
    $("vAddr").value = r.vault; VAULT = r.vault; localStorage.setItem("vantyx.vault", r.vault);
  } catch (e) { $("gOk").textContent = ""; $("scanErr").textContent = e.message; }
  $("gDeploy").disabled = false;
};
$("gRegister").onclick = async () => {
  const v = $("gExisting").value.trim();
  $("gOk").textContent = ""; $("scanErr").textContent = "";
  try {
    await api(`/api/identity/${v}`, { genesis: payload });
    $("gOk").textContent = `This companion now knows the keys of ${v}: it checks every ML-DSA-65 signature, every SLH-DSA-128s rotation, and encrypts the status QR to its ML-KEM-768 key.`;
    $("vAddr").value = v; VAULT = v; localStorage.setItem("vantyx.vault", v);
  } catch (e) { $("scanErr").textContent = e.message; }
};
$("aSubmit").onclick = async () => {
  $("aSubmit").disabled = true; $("aOk").textContent = payload.mode === "fast" ? "Committing, then revealing in the next block…" : "Sending…";
  try {
    const r = await api("/api/submit", { frames: rawFrames });
    $("aOk").textContent = r.ok ? `Done in block ${r.block} (${r.tx.slice(0, 12)}…). ML-DSA-65 identity verified.`
      : `The proof was accepted but the action failed (for example, not enough balance). Tx ${r.tx}.`;
  } catch (e) { $("aOk").textContent = ""; $("scanErr").textContent = e.message; }
  $("aSubmit").disabled = false;
};

// ---------------------------------------------------------------- agents
$("nKind").onchange = () => document.querySelectorAll("[data-k]").forEach((el) => (el.hidden = el.dataset.k !== $("nKind").value));
$("nCreate").onclick = async () => {
  $("nErr").textContent = "";
  try {
    if (!VAULT) throw new Error("load a vault first (Vault page)");
    const kind = $("nKind").value;
    const body = { name: $("nName").value || undefined, kind, vault: VAULT };
    if (kind === "scheduled") Object.assign(body, { to: $("nTo").value.trim(), amount: units($("nAmt").value), everySeconds: Math.round(Number($("nEvery").value) * 3600) });
    else body.maxPerInvoice = units($("nMax").value);
    await api("/api/agents", body); loadAgents();
  } catch (e) { $("nErr").textContent = e.message; }
};
async function loadAgents() {
  const list = await api("/api/agents").catch(() => []);
  $("agTable").querySelector("tbody").innerHTML = list.map((a) => `<tr><td>${esc(a.name)}<br><span class="pill">${a.kind}</span> ${a.paused ? '<span class="pill bad">paused</span>' : ""}</td>
    <td class="mono small">${a.address}</td><td>${a.remaining ? `${usd(a.remaining.today)} / ${usd(a.remaining.total)}` : "no allowance yet"}</td>
    <td><button class="btn" data-pause="${a.id}" data-v="${!a.paused}">${a.paused ? "Resume" : "Pause"}</button></td></tr>`).join("") || `<tr><td colspan="4" class="muted">No agents yet.</td></tr>`;
  document.querySelectorAll("[data-pause]").forEach((b) => (b.onclick = async () => { await api(`/api/agents/${b.dataset.pause}`, { paused: b.dataset.v === "true" }, "PATCH"); loadAgents(); }));
}

// ---------------------------------------------------------------- guardian
$("rSave").onclick = async () => {
  try {
    await api(`/api/guardian/${VAULT}`, { maxSingle: $("rSingle").value ? units($("rSingle").value) : null, maxDaily: $("rDaily").value ? units($("rDaily").value) : null, unknownOwner: $("rOwner").checked });
    loadGuardian();
  } catch (e) { $("gLog").textContent = e.message; }
};
async function loadGuardian() {
  if (!VAULT) return ($("gLog").textContent = "Load a vault first.");
  const g = await api(`/api/guardian/${VAULT}`).catch(() => null);
  if (!g) return ($("gLog").textContent = "Not watching this vault yet.");
  $("gLog").innerHTML = g.events.length ? g.events.map((e) => `${new Date(e.at).toLocaleString()}  ${esc(e.kind)}  ${esc(e.note || (e.amount ? usd(e.amount) + " USDG → " + e.to : e.tx || ""))}`).join("<br>") : "Watching. Nothing yet.";
}

header(); setInterval(header, 8000);
if (VAULT) loadVault();
