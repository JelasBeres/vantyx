// "Contact us" chat on every vantyxvault.com page: the Vantyx assistant first, then a person from the team.
(() => {
  const css = `
  .vx-fab{position:fixed;right:18px;bottom:18px;z-index:9999;width:60px;height:60px;display:grid;place-items:center;background:#4c7fd0;color:#fff;border:2px solid #fff;border-radius:50%;padding:0;box-shadow:0 10px 30px rgba(19,42,85,.32);cursor:pointer;transition:transform .2s ease,background .2s ease}.vx-fab:hover{transform:scale(1.06);background:#2f5fae}.vx-fab svg{width:30px;height:30px;display:block}.vx-fab .x{display:none}.vx-fab[aria-expanded="true"] .chat{display:none}.vx-fab[aria-expanded="true"] .x{display:block}@media (prefers-reduced-motion:reduce){.vx-fab{transition:none}}
  .vx-fab:focus-visible,.vx-panel button:focus-visible,.vx-panel textarea:focus-visible,.vx-panel input:focus-visible{outline:2px solid #132a55;outline-offset:2px}
  .vx-panel{position:fixed;right:18px;bottom:76px;z-index:9999;width:min(380px,calc(100vw - 24px));height:min(560px,calc(100vh - 110px));background:#fff;color:#132a55;border-radius:14px;box-shadow:0 24px 70px rgba(19,42,85,.35);display:flex;flex-direction:column;overflow:hidden;font:14px/1.5 Inter,-apple-system,"Segoe UI",sans-serif}
  .vx-panel[hidden]{display:none}
  .vx-head{background:#4c7fd0;color:#fff;padding:12px 14px;display:flex;justify-content:space-between;align-items:center}
  .vx-head b{font:500 15px "DM Mono",ui-monospace,monospace}.vx-head span{font-size:12px;opacity:.85;display:block}
  .vx-head button{background:none;border:0;color:#fff;font-size:20px;cursor:pointer;line-height:1}
  .vx-log{flex:1;overflow:auto;padding:12px;display:flex;flex-direction:column;gap:8px;background:#f6f9fe}
  .vx-m{max-width:86%;padding:8px 11px;border-radius:12px;white-space:pre-wrap;word-break:break-word}
  .vx-m.user{align-self:flex-end;background:#4c7fd0;color:#fff;border-bottom-right-radius:4px}
  .vx-m.ai,.vx-m.team{align-self:flex-start;background:#fff;border:1px solid #d9e3f4;border-bottom-left-radius:4px}
  .vx-m.team{border-color:#4c7fd0}.vx-m small{display:block;font-size:11px;color:#5a6b8c;margin-bottom:2px}
  .vx-m.system{align-self:center;font-size:12px;color:#5a6b8c;text-align:center;background:none}
  .vx-foot{border-top:1px solid #d9e3f4;padding:10px;display:flex;flex-direction:column;gap:8px}
  .vx-row{display:flex;gap:8px}.vx-row textarea{flex:1;resize:none;height:42px;font:14px/1.5 Inter,sans-serif;border:1px solid #d9e3f4;border-radius:8px;padding:10px 12px;color:#132a55;background:#fff;color-scheme:light;overflow:hidden}.vx-row textarea::placeholder{color:#7a88a5;opacity:1;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  .vx-row button{background:#4c7fd0;color:#fff;border:0;border-radius:8px;padding:0 14px;font:500 13px Inter,sans-serif;cursor:pointer}
  .vx-row button:disabled{opacity:.5}
  .vx-human{background:none;border:1px solid #4c7fd0;color:#2f5fae;border-radius:8px;padding:7px;font:500 13px Inter,sans-serif;cursor:pointer}
  .vx-email{display:flex;gap:6px}.vx-email input{flex:1;border:1px solid #d9e3f4;border-radius:8px;padding:7px 9px;font:13px Inter,sans-serif}
  .vx-note{font-size:11px;color:#5a6b8c}.vx-email[hidden],.vx-human[hidden]{display:none}`;
  const st = document.createElement("style"); st.textContent = css; document.head.appendChild(st);
  const el = (h) => { const t = document.createElement("template"); t.innerHTML = h.trim(); return t.content.firstChild; };
  const fab = el(`<button class="vx-fab" aria-expanded="false" aria-controls="vxPanel" aria-label="Contact us" title="Contact us">
    <svg class="chat" viewBox="0 0 32 32" fill="none" aria-hidden="true"><path d="M3.4 11.2C5.6 2.2 26.4 2.2 28.6 11.2L25 12.2C21.8 6.4 10.2 6.4 7 12.2Z" fill="#fff"/><g stroke="#4c7fd0" stroke-width=".9" stroke-linecap="round"><path d="M6.9 7.4 8.7 9.6M10.6 5.1 11.7 7.7M14.6 4.2 14.9 6.9M17.4 4.2 17.1 6.9M21.4 5.1 20.3 7.7M25.1 7.4 23.3 9.6"/></g><path d="M9.8 11.6h12.4a3.3 3.3 0 0 1 3.3 3.3v6.6a3.3 3.3 0 0 1-3.3 3.3h-6.9l-4.7 3.7c-.6.5-1.5.1-1.5-.7v-3H9.8a3.3 3.3 0 0 1-3.3-3.3v-6.6a3.3 3.3 0 0 1 3.3-3.3Z" fill="#fff"/><circle cx="12" cy="18.2" r="1.5" fill="#4c7fd0"/><circle cx="16" cy="18.2" r="1.5" fill="#4c7fd0"/><circle cx="20" cy="18.2" r="1.5" fill="#4c7fd0"/></svg>
    <svg class="x" viewBox="0 0 32 32" fill="none" aria-hidden="true"><path d="M10 10l12 12M22 10 10 22" stroke="#fff" stroke-width="2.6" stroke-linecap="round"/></svg></button>`);
  const panel = el(`<section class="vx-panel" id="vxPanel" role="dialog" aria-label="Vantyx support chat" hidden>
    <div class="vx-head"><div><b>Vantyx support</b><span id="vxMode">Assistant · a person can join</span></div><button aria-label="Close chat">×</button></div>
    <div class="vx-log" id="vxLog" aria-live="polite"></div>
    <div class="vx-foot">
      <div class="vx-row"><textarea id="vxIn" placeholder="Ask about the vault or a plan…" maxlength="2000" aria-label="Your message"></textarea><button id="vxSend">Send</button></div>
      <button class="vx-human" id="vxHuman">Talk to a person</button>
      <div class="vx-email" id="vxEmailRow" hidden><input id="vxEmail" type="email" placeholder="Email for the reply (optional)" autocomplete="email"><button class="vx-human" id="vxEmailGo">Connect</button></div>
      <span class="vx-note">Never share your seed phrase, keys or passwords here. Vantyx will never ask for them.</span>
    </div></section>`);
  document.body.append(fab, panel);
  const $ = (id) => document.getElementById(id);
  const store = { get() { try { return JSON.parse(localStorage.getItem("vx.support") || "null"); } catch { return null; } }, set(v) { try { localStorage.setItem("vx.support", JSON.stringify(v)); } catch {} } };
  let conv = store.get(), timer = null, busy = false;

  const api = async (path, body) => {
    const r = await fetch("/api/support/" + path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body || {}) });
    const j = await r.json().catch(() => ({ error: "the support service is not reachable" }));
    if (!r.ok) throw new Error(j.error || r.statusText);
    return j;
  };
  const who = { ai: "Assistant", team: "Vantyx team", user: "", system: "" };
  function render(c) {
    $("vxLog").innerHTML = "";
    for (const m of c.messages) {
      const d = document.createElement("div"); d.className = "vx-m " + m.from;
      if (who[m.from]) { const s = document.createElement("small"); s.textContent = who[m.from]; d.appendChild(s); }
      d.appendChild(document.createTextNode(m.text)); $("vxLog").appendChild(d);
    }
    $("vxLog").scrollTop = $("vxLog").scrollHeight;
    $("vxMode").textContent = c.status === "human" ? "With the Vantyx team" : c.status === "closed" ? "Closed · start a new chat" : "Assistant · a person can join";
    $("vxHuman").hidden = c.status !== "ai";
  }
  async function ensure() {
    if (conv && conv.status !== "closed") return;
    const c = await api("start"); conv = { id: c.id, token: c.token, status: c.status }; store.set(conv); render(c);
  }
  async function refresh() {
    if (!conv) return;
    try { const c = await api("poll", { id: conv.id, token: conv.token }); conv.status = c.status; store.set(conv); render(c); }
    catch { conv = null; store.set(null); }
  }
  function sys(text) { const d = document.createElement("div"); d.className = "vx-m system"; d.textContent = text; $("vxLog").appendChild(d); $("vxLog").scrollTop = 1e9; }

  fab.onclick = async () => {
    const open = panel.hidden; panel.hidden = !open; fab.setAttribute("aria-expanded", open);
    if (!open) { clearInterval(timer); return; }
    try { if (conv) await refresh(); await ensure(); } catch (e) { sys(e.message); }
    timer = setInterval(() => conv && conv.status === "human" && refresh(), 8000);
    $("vxIn").focus();
  };
  panel.querySelector(".vx-head button").onclick = () => fab.click();
  async function send() {
    const text = $("vxIn").value.trim(); if (!text || busy) return;
    busy = true; $("vxSend").disabled = true; $("vxIn").value = "";
    try {
      await ensure();
      const d = document.createElement("div"); d.className = "vx-m user"; d.textContent = text; $("vxLog").appendChild(d);
      if (conv.status === "ai") sys("The assistant is writing…"); $("vxLog").scrollTop = 1e9;
      const c = await api("send", { id: conv.id, token: conv.token, text }); conv.status = c.status; store.set(conv); render(c);
    } catch (e) { sys("Not sent: " + e.message); $("vxIn").value = text; }
    busy = false; $("vxSend").disabled = false;
  }
  $("vxSend").onclick = send;
  $("vxIn").addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(); } });
  $("vxHuman").onclick = () => { $("vxEmailRow").hidden = false; $("vxEmail").focus(); };
  $("vxEmailGo").onclick = async () => {
    try { await ensure(); const c = await api("human", { id: conv.id, token: conv.token, email: $("vxEmail").value.trim() }); conv.status = c.status; store.set(conv); $("vxEmailRow").hidden = true; render(c); }
    catch (e) { sys(e.message); }
  };
})();
