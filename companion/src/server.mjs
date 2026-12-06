// Vantyx Companion: the online half. Serves the dashboard and an API on localhost.
// It never holds the vault's keys: it relays what the offline vault signed, runs agents inside their allowances,
// and runs the guardian.
import { createServer } from "node:http";
import { createHash, timingSafeEqual } from "node:crypto";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { join, extname } from "node:path";
import { CONFIG } from "./config.mjs";
import { pub, vaultStatus, deployVault, submit, checkIdentity, remaining, decodeVault } from "./chain.mjs";
import { frames, Joiner } from "./frames.mjs";
import { listAgents, createAgent, updateAgent, tick, agentFetch } from "./agents.mjs";
import { watch, guardianState, noteRelayed, scan } from "./guardian.mjs";
import { privateKeyToAccount } from "viem/accounts";
import { verifyGenesis, sealSync } from "./pq.mjs";

import { keysOf, remember, register, verifyBundle } from "./vaultkeys.mjs";
const PUBLIC = new URL("../public/", import.meta.url).pathname;
const MIME = { ".mjs": "text/javascript", ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".png": "image/png", ".svg": "image/svg+xml", ".ico": "image/x-icon" };
const isAddr = (s) => /^0x[0-9a-fA-F]{40}$/.test(s || "");
const ip = (req) => String(req.headers["x-real-ip"] || req.socket.remoteAddress || "?");
const holderHits = new Map();
const holderLimit = (who) => { const now = Date.now(), a = (holderHits.get(who) || []).filter((t) => now - t < 600_000); if (a.length >= 8) throw new Error("too many tries; wait ten minutes"); a.push(now); holderHits.set(who, a); };
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

function bundleFrom(body) {
  if (body.bundle) return body.bundle;
  if (Array.isArray(body.frames)) {
    const j = new Joiner();
    let data = null;
    for (const f of body.frames) data = j.push(f) || data;
    if (!data) throw new Error(`incomplete: ${j.progress().join(" of ")} frames`);
    return JSON.parse(new TextDecoder().decode(data));
  }
  throw new Error("send { bundle } or { frames: [...] }");
}

// studio: owner only, by the key in <data>/studio/secrets.json (or STUDIO_KEY); 10 wrong keys lock an address out for 10 minutes
const keyDigest = (x) => createHash("sha256").update(String(x)).digest(), studioMisses = new Map();
async function studioGate(req) {
  const S = await import("./studio.mjs"), who = ip(req), now = Date.now(), m = (studioMisses.get(who) || []).filter((t) => now - t < 600_000);
  if (m.length >= 10) throw Object.assign(new Error("Too many wrong keys. Wait 10 minutes."), { status: 429 });
  if (!timingSafeEqual(keyDigest(req.headers["x-studio-key"] || ""), keyDigest(S.STUDIO_KEY))) {
    studioMisses.set(who, [...m, now]); if (studioMisses.size > 5000) studioMisses.clear();
    throw Object.assign(new Error("Wrong studio key."), { status: 401 });
  }
  return S;
}

const routes = [
  // public: the token the site shows in its top bar (CA, ticker, buy link, burns)
  ["GET", /^\/api\/token$/, async () => (await import("./studio.mjs")).publicView()],
  ["GET", /^\/api\/studio\/status$/, async (_, __, req) => (await studioGate(req)).status()],
  ["POST", /^\/api\/studio\/token$/, async (_, b, req) => (await studioGate(req)).saveToken(b)],
  ["POST", /^\/api\/studio\/wallet$/, async (_, b, req) => (await studioGate(req)).saveKey(b.privateKey || "")],
  ["DELETE", /^\/api\/studio\/wallet$/, async (_, __, req) => (await studioGate(req)).removeKey()],
  ["POST", /^\/api\/studio\/buyback$/, async (_, b, req) => (await studioGate(req)).buyback(b.usd)],
  ["POST", /^\/api\/studio\/supply$/, async (_, b, req) => (await studioGate(req)).burnSupply(b.usd)],
  ["POST", /^\/api\/studio\/burn-held$/, async (_, __, req) => (await studioGate(req)).burnHeld()],
  ["GET", /^\/api\/config$/, async () => ({
    chainId: CONFIG.chainId, rpc: CONFIG.rpc, usdg: CONFIG.usdg,
    relayer: CONFIG.relayerKey ? privateKeyToAccount(CONFIG.relayerKey).address : null,
    guardian: CONFIG.guardianKey ? privateKeyToAccount(CONFIG.guardianKey).address : null,
    block: Number(await pub.getBlockNumber()),
  })],
  ["GET", /^\/api\/vault\/(0x[0-9a-fA-F]{40})$/, async (m) => vaultStatus(m[1])],
  // what the offline vault scans to catch up: its counters as animated-QR frames
  ["GET", /^\/api\/vault\/(0x[0-9a-fA-F]{40})\/sync$/, async (m) => {
    const s = await vaultStatus(m[1]);
    const view = { vault: s.vault, nonce: s.nonce, chain_used: s.chain_used, next_leaf: s.next_leaf, mode: s.mode, epoch: s.epoch };
    // encrypted to the vault's ML-KEM-768 key when this companion knows it (always, for vaults it deployed)
    const kem = keysOf(m[1])?.kem;
    const payload = kem ? sealSync(view, kem) : { type: "sync", ...view };
    return { view, encrypted: !!kem, frames: frames(JSON.stringify(payload)) };
  }],
  ["POST", /^\/api\/deploy$/, async (_, b) => {
    const g = b.genesis || (b.frames && bundleFrom({ frames: b.frames }));
    if (!g?.identity || !g?.chain_head || !g?.wots_root) throw new Error("genesis data missing (scan it from the vault app)");
    // the guardian and the cold address come from the signed genesis, never from this request
    const fixed = verifyGenesis(g, CONFIG.chainId);
    const r = await deployVault(g, fixed);
    remember(r.vault, g);
    log(`deployed vault ${r.vault}`);
    return { ...r, ...fixed };
  }],
  // a companion that did not deploy the vault learns its keys by scanning the deploy QR once
  ["POST", /^\/api\/identity\/(0x[0-9a-fA-F]{40})$/, async (m, b) => {
    const g = b.genesis || (b.frames && bundleFrom({ frames: b.frames }));
    await register(m[1], g);
    return { ok: true, vault: m[1] };
  }],
  ["POST", /^\/api\/submit$/, async (_, b) => {
    const bundle = bundleFrom(b);
    if (bundle.chain !== CONFIG.chainId) throw new Error(`signed for chain ${bundle.chain}, this companion is on ${CONFIG.chainId}`);
    const identity = await verifyBundle(bundle);
    noteRelayed(bundle.vault, bundle.action_hash);
    const r = await submit(bundle, log);
    log(`relayed nonce ${bundle.nonce} (${bundle.description}): ${r.ok ? "done" : "proof spent, action failed"}`);
    return { ...r, identity, description: bundle.description };
  }],
  ["GET", /^\/api\/agents$/, async () => {
    const list = listAgents();
    return Promise.all(list.map(async (a) => ({ ...a, remaining: await remaining(a.vault, a.address).catch(() => null) })));
  }],
  ["POST", /^\/api\/agents$/, async (_, b) => createAgent(b)],
  ["PATCH", /^\/api\/agents\/([\w-]+)$/, async (m, b) => updateAgent(m[1], b)],
  ["POST", /^\/api\/agents\/([\w-]+)\/fetch$/, async (m, b) => {
    const r = await agentFetch(m[1], b.url);
    return { status: r.status, body: (await r.text()).slice(0, 2000) };
  }],
  ["GET", /^\/api\/guardian\/(0x[0-9a-fA-F]{40})$/, async (m) => guardianState(m[1])],
  ["POST", /^\/api\/guardian\/(0x[0-9a-fA-F]{40})$/, async (m, b) => { await (await import("./hosted.mjs")).requirePro(m[1]); return watch(m[1], b); }],
  // holder access to the private GitHub repo: sign with a holding wallet, get invited
  ["GET", /^\/api\/holders\/status$/, async () => (await import("./holders.mjs")).status()],
  ["POST", /^\/api\/holders\/claim$/, async (_, b, req) => { holderLimit(ip(req)); return (await import("./holders.mjs")).claim(b); }],
  // support chat: visitors talk to the assistant, then to the team; the team answers from /support/admin/
  ["POST", /^\/api\/support\/start$/, async (_, b, req) => (await import("./support.mjs")).start(ip(req))],
  ["POST", /^\/api\/support\/send$/, async (_, b, req) => (await import("./support.mjs")).send(ip(req), b)],
  ["POST", /^\/api\/support\/human$/, async (_, b, req) => (await import("./support.mjs")).human(ip(req), b)],
  ["POST", /^\/api\/support\/poll$/, async (_, b) => (await import("./support.mjs")).poll(b)],
  ["GET", /^\/api\/support\/admin\/list$/, async (_, __, req) => { const s = await import("./support.mjs"); s.checkAdmin(req.headers.authorization); return s.adminList(); }],
  ["GET", /^\/api\/support\/admin\/c\/([0-9a-f]{12})$/, async (m, __, req) => { const s = await import("./support.mjs"); s.checkAdmin(req.headers.authorization); return s.adminGet(m[1]); }],
  ["POST", /^\/api\/support\/admin\/c\/([0-9a-f]{12})\/reply$/, async (m, b, req) => { const s = await import("./support.mjs"); s.checkAdmin(req.headers.authorization); return s.adminReply(m[1], b.text); }],
  ["POST", /^\/api\/support\/admin\/c\/([0-9a-f]{12})\/close$/, async (m, b, req) => { const s = await import("./support.mjs"); s.checkAdmin(req.headers.authorization); return s.adminClose(m[1]); }],
  // hosted Guardian (paid plan): status is public, rules need a signature from the wallet that paid
  ["GET", /^\/api\/hosted\/(0x[0-9a-fA-F]{40})$/, async (m) => (await import("./hosted.mjs")).status(m[1])],
  ["POST", /^\/api\/hosted\/rules$/, async (_, b) => (await import("./hosted.mjs")).setRules(b)],
  ["GET", /^\/api\/hosted$/, async () => { const h = await import("./hosted.mjs"); return { guardian: h.hostedGuardian(), plans: h.PLANS }; }],
  // a paid API for trying x402 agents: costs 0.25 USDG per call, paid to DEMO_PAYEE (or the relayer)
  ["GET", /^\/demo\/premium$/, async (_, __, req) => {
    const payTo = process.env.VANTYX_DEMO_PAYEE || (CONFIG.relayerKey && privateKeyToAccount(CONFIG.relayerKey).address);
    const p = req.headers["x-payment"];
    if (p) {
      const [invoice, tx] = String(p).split(":");
      const r = await pub.getTransactionReceipt({ hash: tx }).catch(() => null);
      const paid = r?.logs.map((l) => { try { return decodeVault(l); } catch { return null; } }).find((e) => e?.eventName === "AgentPaid"
        && e.args.to.toLowerCase() === payTo.toLowerCase() && e.args.amount >= 250000n && Buffer.from(e.args.memo.slice(2), "hex").toString().replace(/\0+$/, "") === invoice);
      if (paid) return { ok: true, data: "premium answer, paid on chain", tx };
    }
    return { $status: 402, payTo, amount: "250000", asset: CONFIG.usdg, invoice: `inv-${Date.now().toString(36)}` };
  }],
];

const server = createServer(async (req, res) => {
  const url = new URL(req.url, "http://x");
  // the API only answers this machine's own pages
  const origin = req.headers.origin;
  const allowed = process.env.VANTYX_ALLOWED_ORIGIN;
  if (origin && origin !== allowed && !/^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(origin)) { res.writeHead(403).end(); return; }
  // hosted mode serves only the hosted Guardian API: no relaying, agents or deployments for strangers
  if (process.env.VANTYX_HOSTED && !url.pathname.startsWith("/api/hosted") && !url.pathname.startsWith("/api/support") && !url.pathname.startsWith("/api/holders") && !url.pathname.startsWith("/api/studio/") && url.pathname !== "/api/token" && url.pathname !== "/studio") { res.writeHead(404).end("not found"); return; }
  // the owner's studio page: never indexed, never framed
  if (url.pathname === "/studio" && req.method === "GET") {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-cache", "x-robots-tag": "noindex", "x-frame-options": "DENY", "referrer-policy": "no-referrer" }).end(readFileSync(join(PUBLIC, "studio.html")));
    return;
  }
  for (const [method, re, fn] of routes) {
    const m = url.pathname.match(re);
    if (!m || req.method !== method) continue;
    let body = {};
    if (method !== "GET") {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      // a strict-mode bundle (one-time signature + Merkle path + ML-DSA) is 18-31 KB; 256 KB leaves room and still caps abuse
      if (chunks.reduce((n, c) => n + c.length, 0) > 262144) { res.writeHead(413, { "content-type": "application/json" }).end(JSON.stringify({ error: "request too large" })); return; }
      try { body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : {}; } catch { body = {}; }
    }
    try {
      const out = await fn(m, body, req);
      const status = out?.$status || 200;
      if (out?.$status) delete out.$status;
      res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(out ?? null, (_, v) => (typeof v === "bigint" ? v.toString() : v)));
    } catch (e) {
      res.writeHead(e.status || 400, { "content-type": "application/json" }).end(JSON.stringify({ error: e.shortMessage || e.message }));
    }
    return;
  }
  // the dashboard uses the same frame code as the server
  const file = url.pathname === "/frames.js" ? new URL("./frames.mjs", import.meta.url).pathname
    : join(PUBLIC, url.pathname === "/" ? "index.html" : url.pathname.replace(/\.\./g, ""));
  if (existsSync(file) && !file.endsWith("/")) {
    res.writeHead(200, { "content-type": MIME[extname(file)] || "application/octet-stream" }).end(readFileSync(file));
  } else res.writeHead(404).end("not found");
});

server.listen(CONFIG.port, CONFIG.host, () => log(`Vantyx Companion on http://${CONFIG.host}:${CONFIG.port} (chain ${CONFIG.chainId})`));

const loop = (fn, name) => setInterval(() => fn(log).catch((e) => log(`${name}: ${e.shortMessage || e.message}`)), CONFIG.pollMs);
loop(tick, "agents");
if (CONFIG.guardianKey) loop(scan, "guardian");
// the hosted server starts the holder re-check loop at boot (it only runs once the token and GitHub token are set)
if (process.env.VANTYX_HOSTED) import("./holders.mjs").catch((e) => log("holders:", e.message));
