// Holder access on a fork of Robinhood Chain mainnet, with a stand-in GitHub API on localhost.
// USDG stands in for the Vantyx token (min 50). Checks: a holder is invited; a wallet below the minimum, a wrong
// signature and an old signature are refused; moving a wallet to another username removes the old one; the re-check
// removes access when the balance drops and restores it when it comes back.
//   node test/holders-fork.mjs
import { spawn, execFileSync } from "node:child_process";
import { readFileSync, mkdtempSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import assert from "node:assert/strict";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";

const FORK = "http://127.0.0.1:8552", GHPORT = 5897, USDG = "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168";
const procs = []; process.on("exit", () => procs.forEach((p) => p.kill()));
const cast = (...a) => execFileSync("cast", [...a, "--rpc-url", FORK], { encoding: "utf8" }).trim();

// stand-in GitHub: users, collaborators and pending invitations of one repo
const collab = new Set(), invites = new Map(); let nextInv = 1;
createServer((req, res) => {
  const u = new URL(req.url, "http://x"), send = (s, b) => res.writeHead(s, { "content-type": "application/json" }).end(b ? JSON.stringify(b) : "");
  assert.equal(req.headers.authorization, "Bearer test-token");
  let m;
  if ((m = u.pathname.match(/^\/users\/([^/]+)$/))) return ["alice", "bob", "carol"].includes(m[1].toLowerCase()) ? send(200, { login: m[1].toLowerCase(), type: "User" }) : send(404);
  if ((m = u.pathname.match(/^\/repos\/vantyxvault\/holders\/collaborators\/([^/]+)$/))) {
    if (req.method === "PUT") { invites.set(nextInv++, m[1]); return send(201, {}); }
    if (req.method === "DELETE") { collab.delete(m[1]); return send(204); }
  }
  if (u.pathname === "/repos/vantyxvault/holders/invitations") return send(200, [...invites].map(([id, login]) => ({ id, invitee: { login } })));
  if ((m = u.pathname.match(/^\/repos\/vantyxvault\/holders\/invitations\/(\d+)$/)) && req.method === "DELETE") { invites.delete(+m[1]); return send(204); }
  send(404);
}).listen(GHPORT);
const pending = () => [...invites.values()].sort();

procs.push(spawn("anvil", ["--fork-url", "https://rpc.mainnet.chain.robinhood.com", "--port", "8552", "--silent"]));
await sleep(8000);
const holder = readFileSync("/tmp/vx-payer.txt", "utf8").trim();
cast("rpc", "anvil_impersonateAccount", holder); cast("rpc", "anvil_setBalance", holder, "0x8AC7230489E80000");
const rich = privateKeyToAccount(generatePrivateKey()), poor = privateKeyToAccount(generatePrivateKey());
cast("send", USDG, "transfer(address,uint256)", rich.address, "60000000", "--from", holder, "--unlocked");
cast("send", USDG, "transfer(address,uint256)", poor.address, "10000000", "--from", holder, "--unlocked");

Object.assign(process.env, { VANTYX_TOKEN: USDG, VANTYX_HOLDER_MIN: "50", VANTYX_TOKEN_RPC: FORK, GITHUB_HOLDERS_TOKEN: "test-token",
  GITHUB_API: `http://127.0.0.1:${GHPORT}`, VANTYX_HOLDERS_REPO: "vantyxvault/holders", VANTYX_DATA: mkdtempSync(join(tmpdir(), "vx-holders-")), VANTYX_HOLDERS_RECHECK_MS: "999999999" });
const H = await import("../src/holders.mjs");
const sign = async (acct, github, ts = Date.now()) => ({ github, wallet: acct.address, ts, signature: await acct.signMessage({ message: H.claimMessage(github, acct.address, ts) }) });

const st = await H.status();
assert.equal(st.open, true); assert.equal(st.min, "50"); console.log("ok status:", st.symbol, "min", st.min);

const r = await H.claim(await sign(rich, "Alice"));
assert.equal(r.github, "alice"); assert.deepEqual(pending(), ["alice"]); console.log("ok holder invited");

await assert.rejects(H.claim(await sign(poor, "bob")), /needs at least 50/); console.log("ok below minimum refused");
const forged = await sign(poor, "bob"); forged.wallet = rich.address;
await assert.rejects(H.claim(forged), /does not match/); console.log("ok signature from another wallet refused");
await assert.rejects(H.claim(await sign(rich, "bob", Date.now() - 3600_000)), /too old/); console.log("ok old signature refused");
await assert.rejects(H.claim(await sign(rich, "nobody")), /No GitHub user/); console.log("ok unknown GitHub user refused");

await H.claim(await sign(rich, "carol"));
assert.deepEqual(pending(), ["carol"]); console.log("ok moving the wallet removes the old username");

// balance drops: re-check removes access; balance back: re-check restores it
cast("rpc", "anvil_impersonateAccount", rich.address); cast("rpc", "anvil_setBalance", rich.address, "0x8AC7230489E80000");
cast("send", USDG, "transfer(address,uint256)", holder, "20000000", "--from", rich.address, "--unlocked");
await H.recheck(); assert.deepEqual(pending(), []); console.log("ok re-check removes access below the minimum");
cast("send", USDG, "transfer(address,uint256)", rich.address, "20000000", "--from", holder, "--unlocked");
await H.recheck(); assert.deepEqual(pending(), ["carol"]); console.log("ok re-check restores access");

console.log("ALL HOLDER TESTS PASSED"); process.exit(0);
