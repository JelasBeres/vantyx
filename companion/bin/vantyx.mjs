#!/usr/bin/env node
// vantyx-cli: the online half of Vantyx on the command line.
//   npx vantyx-cli companion             dashboard + relayer + agents + guardian on http://127.0.0.1:5893
//   npx vantyx-cli status <vault>        a vault's mode, counters and balance, read from Robinhood Chain
//   npx vantyx-cli submit <frames.txt>   put an action signed by the offline vault on chain (fast or strict)
//   npx vantyx-cli register <vault> <genesis.txt>  learn a vault's keys from its deploy QR (once, if this companion did not deploy it)
//   npx vantyx-cli agents                list agents and what they may still spend
//   npx vantyx-cli agent new <vault> scheduled|x402 [--to 0x… --amount 25 --every-hours 24 | --max 1]
//   npx vantyx-cli guardian <vault> [--max-single 1000] [--max-daily 2500] [--unknown-owner]
// Keys (online, gas only): VANTYX_RELAYER_KEY, VANTYX_GUARDIAN_KEY. Data: ~/.vantyx (VANTYX_DATA to change).
// The vault's own keys are never needed here: they stay on the offline machine.
import { readFileSync } from "node:fs";

process.env.VANTYX_CLI = "1";
const [cmd, ...rest] = process.argv.slice(2);
const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url)));
const flag = (name, def = null) => { const i = rest.indexOf(`--${name}`); return i >= 0 ? (rest[i + 1] && !rest[i + 1].startsWith("--") ? rest[i + 1] : true) : def; };
const usd = (u) => { const v = BigInt(u || 0); return `${v / 1000000n}.${(v % 1000000n).toString().padStart(6, "0")}`; };
const units = (s) => { const m = String(s).match(/^(\d+)(?:\.(\d{0,6}))?$/); if (!m) throw new Error(`not an amount: ${s}`); return (BigInt(m[1]) * 1000000n + BigInt((m[2] || "").padEnd(6, "0"))).toString(); };
const fail = (m) => { console.error(`vantyx: ${m}`); process.exit(1); };
const HELP = readFileSync(new URL(import.meta.url), "utf8").split("\n").filter((l) => l.startsWith("//")).map((l) => l.slice(3)).join("\n");

try {
  switch (cmd) {
    case "companion":
    case "start":
      if (flag("port")) process.env.PORT = String(flag("port"));
      await import("../src/server.mjs");
      break;
    case "status": {
      const vault = rest[0] || fail("usage: vantyx status <vault address>");
      const { vaultStatus } = await import("../src/chain.mjs");
      const s = await vaultStatus(vault);
      console.log(`vault        ${s.vault}
identity     ${s.identity.slice(2, 18).toUpperCase().match(/.{4}/g).join("-")}
mode         ${s.mode === 0 ? "fast (hash chain)" : "strict (Winternitz)"}
next action  #${s.nonce}
left         ${s.mode === 0 ? `${s.chainLeft} chain links` : `${s.oneTimeKeysLeft} one-time keys`}
USDG         ${usd(s.usdg)}
guardian     ${s.guardian}
evacuates to ${s.evacuateTo}`);
      break;
    }
    case "submit": {
      const file = rest[0] || fail("usage: vantyx submit <file with VX1 frames or a signed JSON bundle>");
      const text = readFileSync(file, "utf8").trim();
      const { submit } = await import("../src/chain.mjs");
      const { Joiner } = await import("../src/frames.mjs");
      let bundle;
      if (text.startsWith("{")) bundle = JSON.parse(text);
      else { const j = new Joiner(); let d = null; for (const f of text.split(/\s+/)) if (f.startsWith("VX1/")) d = j.push(f) || d; if (!d) fail(`only ${j.progress().join(" of ")} frames`); bundle = JSON.parse(new TextDecoder().decode(d)); }
      const { verifyBundle } = await import("../src/vaultkeys.mjs");
      await verifyBundle(bundle);
      console.log(`relaying #${bundle.nonce}: ${bundle.description} (ML-DSA-65 verified${bundle.kind === 7 ? ", SLH-DSA-128s verified" : ""})`);
      const r = await submit(bundle, (m) => console.log(`  ${m}`));
      console.log(r.ok ? `done in block ${r.block}: ${r.tx}` : `proof spent but the action failed: ${r.tx}`);
      break;
    }
    case "register": {
      // once per vault this companion did not deploy: the deploy QR's frames (or the genesis JSON), saved to a file
      const [vault, file] = rest;
      if (!vault || !file) fail("usage: vantyx register <vault> <file with the deploy QR's VX1 frames>");
      const text = readFileSync(file, "utf8").trim();
      const { Joiner } = await import("../src/frames.mjs");
      let g;
      if (text.startsWith("{")) g = JSON.parse(text);
      else { const j = new Joiner(); let d = null; for (const f of text.split(/\s+/)) if (f.startsWith("VX1/")) d = j.push(f) || d; if (!d) fail(`only ${j.progress().join(" of ")} frames`); g = JSON.parse(new TextDecoder().decode(d)); }
      await (await import("../src/vaultkeys.mjs")).register(vault, g);
      console.log(`registered ${vault}: ML-DSA-65, SLH-DSA-128s and ML-KEM-768 keys checked against the contract`);
      break;
    }
    case "agents": {
      const { listAgents } = await import("../src/agents.mjs");
      const { remaining } = await import("../src/chain.mjs");
      const list = listAgents();
      if (!list.length) console.log("no agents yet: vantyx agent new <vault> scheduled|x402");
      for (const a of list) {
        const r = await remaining(a.vault, a.address).catch(() => null);
        console.log(`${a.id}  ${a.kind.padEnd(9)} ${a.name.padEnd(14)} ${a.address}  ${r ? `${usd(r.today)} today, ${usd(r.total)} total` : "no allowance yet"}${a.paused ? "  (paused)" : ""}`);
      }
      break;
    }
    case "agent": {
      if (rest[0] !== "new") fail("usage: vantyx agent new <vault> scheduled|x402 …");
      const [, vault, kind] = rest;
      const { createAgent } = await import("../src/agents.mjs");
      const a = await createAgent({ vault, kind, name: flag("name") || kind, to: flag("to"), amount: flag("amount") && units(flag("amount")), everySeconds: flag("every-hours") && Number(flag("every-hours")) * 3600, maxPerInvoice: flag("max") && units(flag("max")) });
      console.log(`agent ${a.id} created: ${a.address}\nGive it an allowance in the vault app (Agents), and send it a little ETH for gas.`);
      break;
    }
    case "guardian": {
      const vault = rest[0] || fail("usage: vantyx guardian <vault> [--max-single N] [--max-daily N] [--unknown-owner]");
      const { watch } = await import("../src/guardian.mjs");
      await (await import("../src/hosted.mjs")).requirePro(vault);
      watch(vault, { maxSingle: flag("max-single") && units(flag("max-single")), maxDaily: flag("max-daily") && units(flag("max-daily")), unknownOwner: !!flag("unknown-owner") });
      console.log(`guardian rules saved for ${vault}. They run while \`vantyx companion\` is running with VANTYX_GUARDIAN_KEY set.`);
      break;
    }
    case "--version":
    case "-v":
    case "version":
      console.log(pkg.version);
      break;
    default:
      console.log(HELP);
      if (cmd && !["help", "--help", "-h"].includes(cmd)) process.exit(1);
  }
} catch (e) {
  fail(e.shortMessage || e.message);
}
