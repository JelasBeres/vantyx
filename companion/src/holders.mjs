// Holder access to the private GitHub repos: the source code (vantyxvault/vantyx) and the holders repo (vantyxvault/holders).
// A holder signs one message with their wallet that names their GitHub username. If the wallet holds at least the
// minimum of the Vantyx token, the server invites that username to the repo with read access. Every 30 minutes the
// server checks each wallet again and removes access when the balance drops below the minimum.
// One wallet unlocks one GitHub account; moving it to another username removes the old one.
//
// Settings (.env): VANTYX_TOKEN (ERC-20 address; else the CA saved in the studio; none = closed until launch), VANTYX_HOLDER_MIN (whole tokens),
// VANTYX_TOKEN_RPC (defaults to Robinhood Chain), GITHUB_HOLDERS_TOKEN (fine-grained token, collaborators on the repo),
// VANTYX_HOLDERS_REPO (comma-separated, default vantyxvault/vantyx,vantyxvault/holders; the token needs Administration on
// each), VANTYX_HOLDERS_RECHECK_MS (default 30 min).
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { createPublicClient, http, parseAbi, verifyMessage, getAddress, parseUnits, formatUnits } from "viem";
import { CONFIG } from "./config.mjs";

const FILE = join(CONFIG.dataDir, "holders.json");
const D = existsSync(FILE) ? JSON.parse(readFileSync(FILE, "utf8")) : { wallets: {} };
const save = () => writeFileSync(FILE, JSON.stringify(D), { mode: 0o600 });
const ERC20 = parseAbi(["function balanceOf(address) view returns (uint256)", "function decimals() view returns (uint8)", "function symbol() view returns (string)"]);
const REPOS = (process.env.VANTYX_HOLDERS_REPO || "vantyxvault/vantyx,vantyxvault/holders").split(",").map((r) => r.trim()).filter(Boolean);
const REPO = REPOS.join(" and "); // as it reads in the signed message
import { tokenAddress } from "./token.mjs";
const MIN = process.env.VANTYX_HOLDER_MIN || "0";
const GH = process.env.GITHUB_HOLDERS_TOKEN || "";
const client = createPublicClient({ transport: http(process.env.VANTYX_TOKEN_RPC || CONFIG.rpc) });
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), "[holders]", ...a);

const GH_USER = /^[a-zA-Z0-9](?:[a-zA-Z0-9]|-(?=[a-zA-Z0-9])){0,38}$/;
export const claimMessage = (github, wallet, ts) =>
  `Vantyx holders\nGive this GitHub account read access to ${REPO}: ${github}\nWallet: ${String(wallet).toLowerCase()}\nTime: ${ts}`;

let meta = null;
async function token() {
  const address = tokenAddress();
  if (!address) return null;
  if (meta?.address !== address) {
    const [decimals, symbol] = await Promise.all([client.readContract({ address, abi: ERC20, functionName: "decimals" }), client.readContract({ address, abi: ERC20, functionName: "symbol" }).catch(() => "VANTYX")]);
    meta = { address, decimals, symbol, min: parseUnits(MIN, decimals) };
  }
  return meta;
}
const balance = (wallet) => client.readContract({ address: tokenAddress(), abi: ERC20, functionName: "balanceOf", args: [wallet] });

async function gh(method, path, body) {
  const r = await fetch(`${process.env.GITHUB_API || "https://api.github.com"}${path}`, {
    method, headers: { authorization: `Bearer ${GH}`, accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28", "user-agent": "vantyx-holders" },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (r.status === 404 && method === "GET") return null;
  if (!r.ok && r.status !== 204) throw new Error(`GitHub said ${r.status}`);
  return r.status === 204 ? {} : r.json().catch(() => ({}));
}
async function invite(user) {
  for (const repo of REPOS) await gh("PUT", `/repos/${repo}/collaborators/${user}`, { permission: "pull" });
}
async function revoke(user) {
  for (const repo of REPOS) {
    await gh("DELETE", `/repos/${repo}/collaborators/${user}`).catch(() => {});
    const pending = (await gh("GET", `/repos/${repo}/invitations?per_page=100`)) || [];
    for (const i of pending) if (i.invitee?.login?.toLowerCase() === user.toLowerCase()) await gh("DELETE", `/repos/${repo}/invitations/${i.id}`).catch(() => {});
  }
}

export async function status() {
  const t = await token().catch(() => null);
  return { open: !!(t && GH), repo: REPO, symbol: t?.symbol || null, min: t ? formatUnits(t.min, t.decimals) : null, token: t?.address || null,
    note: t && GH ? null : "Holder access opens at launch, when the token address is announced." };
}

export async function claim({ github, wallet, ts, signature }) {
  const t = await token();
  if (!t || !GH) throw new Error("Holder access opens at launch.");
  github = String(github || "").trim().replace(/^@/, "");
  if (!GH_USER.test(github)) throw new Error("That is not a valid GitHub username.");
  wallet = getAddress(wallet);
  if (!Number.isFinite(+ts) || Math.abs(Date.now() - +ts) > 10 * 60_000) throw new Error("The signature is too old. Sign again.");
  if (!(await verifyMessage({ address: wallet, message: claimMessage(github, wallet, ts), signature }))) throw new Error("The signature does not match this wallet.");
  const bal = await balance(wallet);
  if (bal < t.min) throw new Error(`This wallet holds ${formatUnits(bal, t.decimals)} ${t.symbol}; access needs at least ${formatUnits(t.min, t.decimals)}.`);
  const user = await gh("GET", `/users/${github}`);
  if (!user || user.type !== "User") throw new Error("No GitHub user with that name.");
  const prev = D.wallets[wallet];
  if (prev && prev.github.toLowerCase() !== user.login.toLowerCase() && !prev.revoked) await revoke(prev.github);
  await invite(user.login);
  D.wallets[wallet] = { github: user.login, at: Date.now(), checked: Date.now(), revoked: false };
  save(); log("access", user.login, wallet);
  return { ok: true, github: user.login, repo: REPO, repos: REPOS, invite: "https://github.com/notifications", invites: REPOS.map((r) => `https://github.com/${r}/invitations`) };
}

// re-check every holder; remove access below the minimum, give it back if they hold again
export async function recheck() {
  const t = await token().catch(() => null);
  if (!t || !GH) return;
  for (const [wallet, w] of Object.entries(D.wallets)) {
    try {
      const ok = (await balance(wallet)) >= t.min;
      if (!ok && !w.revoked) { await revoke(w.github); w.revoked = true; log("revoked", w.github, wallet); }
      else if (ok && w.revoked) { await invite(w.github); w.revoked = false; log("restored", w.github, wallet); }
      w.checked = Date.now();
    } catch (e) { log("check failed", wallet, e.message); }
  }
  save();
}
if (GH) setInterval(() => recheck().catch(() => {}), +(process.env.VANTYX_HOLDERS_RECHECK_MS || 30 * 60_000)).unref();
