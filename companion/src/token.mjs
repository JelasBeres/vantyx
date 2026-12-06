// The Vantyx token's address, for the holders gate and Guardian Pro: VANTYX_TOKEN in .env, or else the CA the owner saved in
// the studio (<data>/studio/token.json). Read on every call, so saving the CA in the studio switches both on without a restart.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { getAddress } from "viem";
import { CONFIG } from "./config.mjs";

export function tokenAddress() {
  const env = process.env.VANTYX_TOKEN;
  if (env) return getAddress(String(env).toLowerCase());
  try {
    const ca = JSON.parse(readFileSync(join(CONFIG.dataDir, "studio", "token.json"), "utf8")).ca;
    return ca ? getAddress(String(ca).toLowerCase()) : null;
  } catch { return null; }
}
