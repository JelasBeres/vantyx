#!/usr/bin/env node
// Sets the support-inbox password for the hosted server: asks for it without echoing, stores only a scrypt hash in .env.
//   node bin/admin-password.mjs            (run on the server, in /opt/vantyx-hosted)
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { randomBytes, scryptSync } from "node:crypto";

const ask = (q) => new Promise((res) => {
  process.stdout.write(q);
  const input = process.stdin;
  input.setRawMode?.(true); input.resume(); input.setEncoding("utf8");
  let s = "";
  input.on("data", function on(ch) {
    if (ch === "\r" || ch === "\n") { input.setRawMode?.(false); input.pause(); input.removeListener("data", on); process.stdout.write("\n"); res(s); }
    else if (ch === "\u0003") process.exit(1);
    else if (ch === "\u007f") s = s.slice(0, -1);
    else s += ch;
  });
});
const pw = await ask("New support inbox password (at least 12 characters): ");
if (pw.length < 12) { console.error("too short"); process.exit(1); }
if ((await ask("Again: ")) !== pw) { console.error("they don't match"); process.exit(1); }
const salt = randomBytes(16);
const line = `VANTYX_ADMIN_HASH=${salt.toString("hex")}:${scryptSync(pw, salt, 32).toString("hex")}`;
const file = new URL("../.env", import.meta.url).pathname;
const env = existsSync(file) ? readFileSync(file, "utf8").split("\n").filter((l) => l && !l.startsWith("VANTYX_ADMIN_HASH=")) : [];
writeFileSync(file, [...env, line].join("\n") + "\n", { mode: 0o600 });
console.log("Saved. Apply it: pm2 restart ecosystem.config.cjs --update-env");
