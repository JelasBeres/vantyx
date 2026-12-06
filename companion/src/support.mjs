// Support chat for vantyxvault.com. A visitor talks to Claude first; Claude can look up a vault's plan and payments on
// chain. "Talk to a person" hands the conversation to the Vantyx team, who reply from the admin inbox.
// Refunds and payment fixes are decided by a person only; the assistant never promises them.
import Anthropic from "@anthropic-ai/sdk";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import { parseAbiItem, getAddress, isHash, decodeEventLog } from "viem";
import { CONFIG } from "./config.mjs";
import { pub } from "./chain.mjs";
import { PLANS, plan } from "./hosted.mjs";

const FILE = join(CONFIG.dataDir, "support.json");
const D = existsSync(FILE) ? JSON.parse(readFileSync(FILE, "utf8")) : { convs: {} };
const save = () => writeFileSync(FILE, JSON.stringify(D), { mode: 0o600 });
const MAX_TEXT = 2000, MAX_AI_TURNS = 40;
const SUBSCRIBED = parseAbiItem("event Subscribed(address indexed vault, address indexed payer, uint8 plan, bool yearly, uint256 periods, uint256 amount, uint64 until)");
const PLANS_FROM = BigInt(process.env.VANTYX_PLANS_FROM || "130747648");
const usd = (v) => `${Number(v) / 1e6} USDG`;

// ---------------------------------------------------------------- rate limits (per IP, in memory)
const hits = new Map();
function limit(ip, key, max, perMs) {
  const k = `${ip}|${key}`, now = Date.now();
  const arr = (hits.get(k) || []).filter((t) => now - t < perMs);
  if (arr.length >= max) throw new Error("too many requests; wait a little and try again");
  arr.push(now); hits.set(k, arr);
}

// ---------------------------------------------------------------- the assistant
const SYSTEM = `You are the support assistant on vantyxvault.com, the website of Vantyx Labs. Answer in the visitor's language, briefly and plainly.

What Vantyx is:
- Vantyx Vault: a desktop app (macOS, Windows, Linux) that makes a 24-word seed and post-quantum keys (ML-DSA-65, SLH-DSA, ML-KEM-768) on an offline computer. Approvals leave as animated QR codes.
- Each user deploys their own VantyxVault contract on Robinhood Chain (chain id 4663) holding USDG. The contract checks hash-based proofs on chain (fast mode: hash chain with commit and reveal; strict mode: Winternitz signatures). ML-DSA-65 is the vault's identity signature, checked off chain.
- vantyx-cli (npx vantyx-cli) is the online companion: relayer, agents, guardian, dashboard.
- Plans, per vault: Core is free (offline vault and post-quantum keys). Guardian Pro is 19 USDG a month or 190 USDG a year, and adds AI agents (scheduled payments, x402) and the 24/7 Guardian, hosted by Vantyx. Team is 79 USDG a month or 790 a year. Pay at vantyxvault.com/subscribe/ in USDG on Robinhood Chain; the plan starts as soon as the payment confirms, with no manual step. Visa, Mastercard and other methods are coming soon.
- Payment contract ${PLANS}, no admin, verified on Sourcify. Payments go straight to the Vantyx treasury.
- After paying for the hosted Guardian: set the vault's guardian to the hosted guardian address shown on the subscribe page (in the vault app), then save rules there with the wallet that paid.
- The contracts have not had an external audit yet; say so if asked about safety.

How to help with payments: use the lookup tools to check what the chain says before answering. Say exactly what you found.

Hard rules:
- Never ask for or accept a seed phrase, private key, password or backup share. If someone offers one, tell them not to share it with anyone, including Vantyx.
- You cannot move funds, refund, extend a plan or change anything. Refunds, missing or wrong payments and anything you cannot settle go to a person: tell the visitor to press "Talk to a person" and that the team will reply in this chat.
- Don't give investment advice. Don't invent features, prices, dates or numbers.`;

const TOOLS = [
  {
    name: "vault_plan",
    description: "Look up a vault's current plan (none, Guardian Pro or Team), when it ends, and every payment made for it on chain, read from the VantyxPlans contract on Robinhood Chain.",
    strict: true,
    input_schema: { type: "object", properties: { vault: { type: "string", description: "The vault contract address, 0x followed by 40 hex characters" } }, required: ["vault"], additionalProperties: false },
  },
  {
    name: "payment_tx",
    description: "Look up a transaction hash on Robinhood Chain: whether it succeeded, and whether it paid for a Vantyx plan (which vault, how much, until when).",
    strict: true,
    input_schema: { type: "object", properties: { hash: { type: "string", description: "Transaction hash, 0x followed by 64 hex characters" } }, required: ["hash"], additionalProperties: false },
  },
];

async function runTool(name, input) {
  if (name === "vault_plan") {
    let vault;
    try { vault = getAddress(String(input.vault).toLowerCase()); } catch { return "That is not a valid address."; }
    const p = await plan(vault);
    const head = await pub.getBlockNumber();
    const pays = [];
    for (let from = PLANS_FROM; from <= head; from += 2_000_000n) {
      const to = from + 1_999_999n > head ? head : from + 1_999_999n;
      for (const l of await pub.getLogs({ address: PLANS, event: SUBSCRIBED, args: { vault }, fromBlock: from, toBlock: to }))
        pays.push({ tx: l.transactionHash, payer: l.args.payer, plan: l.args.plan === 2 ? "Team" : "Guardian Pro", yearly: l.args.yearly, periods: Number(l.args.periods), amount: usd(l.args.amount), until: new Date(Number(l.args.until) * 1000).toISOString() });
    }
    return JSON.stringify({ vault, plan: p.name, until: p.until ? new Date(p.until * 1000).toISOString() : null, payments: pays });
  }
  if (name === "payment_tx") {
    if (!isHash(input.hash)) return "That is not a transaction hash.";
    const r = await pub.getTransactionReceipt({ hash: input.hash }).catch(() => null);
    if (!r) return "No such transaction on Robinhood Chain (yet). It may be pending, on another network, or mistyped.";
    const pay = r.logs.filter((l) => l.address.toLowerCase() === PLANS.toLowerCase()).map((l) => {
      try { return decodeEventLog({ abi: [SUBSCRIBED], data: l.data, topics: l.topics }).args; } catch { return null; }
    }).filter(Boolean);
    return JSON.stringify({ status: r.status, to: r.to, block: Number(r.blockNumber), planPayment: pay.length ? { vault: pay[0].vault, payer: pay[0].payer, amount: usd(pay[0].amount), until: new Date(Number(pay[0].until) * 1000).toISOString() } : null });
  }
  return "Unknown tool.";
}

let client = null;
const anthropic = () => (client ??= new Anthropic()); // reads ANTHROPIC_API_KEY from the environment

async function aiReply(conv) {
  if (!process.env.ANTHROPIC_API_KEY && !process.env.ANTHROPIC_AUTH_TOKEN) return "The assistant isn't switched on yet. Press \"Talk to a person\" and the team will reply here.";
  const messages = conv.ai;
  for (let step = 0; step < 6; step++) {
    let res;
    try {
      res = await anthropic().beta.messages.create({
        model: "claude-opus-5-5",
        max_tokens: 2000,
        system: SYSTEM,
        cache_control: { type: "ephemeral" },
        output_config: { effort: "low" },
        betas: ["server-side-fallback-2026-07-01"],
        fallbacks: "default",
        tools: TOOLS,
        messages,
      });
    } catch (e) {
      if (e instanceof Anthropic.RateLimitError) return "The assistant is busy right now. Try again in a minute, or press \"Talk to a person\".";
      if (e instanceof Anthropic.AuthenticationError) return "The assistant isn't available right now. Press \"Talk to a person\" and the team will reply here.";
      if (e instanceof Anthropic.APIError) return "The assistant had a problem answering. Press \"Talk to a person\" and the team will reply here.";
      throw e;
    }
    messages.push({ role: "assistant", content: res.content });
    if (res.stop_reason === "refusal") return "I can't help with that here. Press \"Talk to a person\" and the team will reply in this chat.";
    if (res.stop_reason !== "tool_use") return res.content.filter((b) => b.type === "text").map((b) => b.text).join("\n").trim() || "…";
    const results = [];
    for (const b of res.content.filter((x) => x.type === "tool_use")) {
      let out;
      try { out = await runTool(b.name, b.input); } catch (e) { out = `Lookup failed: ${e.shortMessage || e.message}`; }
      results.push({ type: "tool_result", tool_use_id: b.id, content: out });
    }
    messages.push({ role: "user", content: results });
  }
  return "I couldn't finish that. Press \"Talk to a person\" and the team will reply here.";
}

// ---------------------------------------------------------------- visitor API
const pubView = (c) => ({ id: c.id, status: c.status, messages: c.messages });
function get(id, token) {
  const c = D.convs[id];
  if (!c || typeof token !== "string" || token.length !== c.token.length || !timingSafeEqual(Buffer.from(token), Buffer.from(c.token))) throw new Error("conversation not found");
  return c;
}

export function start(ip) {
  limit(ip, "start", 8, 3600_000);
  const id = randomBytes(6).toString("hex"), token = randomBytes(18).toString("hex");
  D.convs[id] = { id, token, created: Date.now(), updated: Date.now(), status: "ai", email: null, aiTurns: 0, unread: false,
    messages: [{ from: "ai", text: "Hi, I'm the Vantyx assistant. Ask me anything about the vault, plans or a payment. You can also talk to a person on the team.", at: Date.now() }], ai: [] };
  save();
  return { id, token, ...pubView(D.convs[id]) };
}

export async function send(ip, { id, token, text }) {
  limit(ip, "send", 30, 600_000);
  const c = get(id, token);
  text = String(text || "").trim().slice(0, MAX_TEXT);
  if (!text) throw new Error("empty message");
  c.messages.push({ from: "user", text, at: Date.now() });
  c.updated = Date.now();
  if (c.status === "human") { c.unread = true; save(); return pubView(c); }
  if (c.aiTurns >= MAX_AI_TURNS) { c.messages.push({ from: "ai", text: "This chat is long. Press \"Talk to a person\" to continue with the team.", at: Date.now() }); save(); return pubView(c); }
  c.aiTurns += 1;
  c.ai.push({ role: "user", content: text });
  const reply = await aiReply(c);
  c.messages.push({ from: "ai", text: reply, at: Date.now() });
  c.updated = Date.now();
  save();
  return pubView(c);
}

export function human(ip, { id, token, email }) {
  limit(ip, "human", 10, 3600_000);
  const c = get(id, token);
  if (email && /^[^\s@]{1,64}@[^\s@]{1,190}\.[a-z]{2,}$/i.test(email)) c.email = String(email).slice(0, 254);
  if (c.status !== "human") {
    c.status = "human"; c.unread = true;
    c.messages.push({ from: "system", text: "You're now talking to the Vantyx team. A person will reply in this chat" + (c.email ? ` (we may also write to ${c.email})` : "") + ". Keep this page open or come back later: the chat is saved in this browser.", at: Date.now() });
  }
  c.updated = Date.now(); save();
  return pubView(c);
}

export function poll({ id, token }) { return pubView(get(id, token)); }

// ---------------------------------------------------------------- admin (the Vantyx team)
export function checkAdmin(header) {
  const hash = process.env.VANTYX_ADMIN_HASH; // "salt:hex" made by bin/admin-password.mjs
  const pw = String(header || "").replace(/^Bearer /, "");
  if (!hash || !pw) throw new Error("not allowed");
  const [salt, want] = hash.split(":");
  const got = scryptSync(pw, Buffer.from(salt, "hex"), 32);
  if (!timingSafeEqual(got, Buffer.from(want, "hex"))) throw new Error("not allowed");
}
export function adminList() {
  return Object.values(D.convs).sort((a, b) => b.updated - a.updated).slice(0, 200).map((c) => ({
    id: c.id, status: c.status, email: c.email, unread: c.unread, updated: c.updated, last: c.messages.at(-1)?.text.slice(0, 120), count: c.messages.length,
  }));
}
export function adminGet(id) { const c = D.convs[id]; if (!c) throw new Error("not found"); c.unread = false; save(); return { ...pubView(c), email: c.email }; }
export function adminReply(id, text) {
  const c = D.convs[id]; if (!c) throw new Error("not found");
  text = String(text || "").trim().slice(0, 4000); if (!text) throw new Error("empty");
  c.messages.push({ from: "team", text, at: Date.now() }); c.status = "human"; c.updated = Date.now(); c.unread = false; save();
  return pubView(c);
}
export function adminClose(id) { const c = D.convs[id]; if (!c) throw new Error("not found"); c.status = "closed"; c.messages.push({ from: "system", text: "The team closed this conversation. Start a new one any time.", at: Date.now() }); save(); return pubView(c); }
