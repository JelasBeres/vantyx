// Settings come from the environment. Keys here are online "hot" keys that can only pay gas (relayer), spend inside
// an allowance (agents) or evacuate to the owner's fixed address (guardian). The vault's own keys never come online.
import { mkdirSync } from "node:fs";
import { resolve, join } from "node:path";
import { homedir } from "node:os";

const env = process.env;
export const CONFIG = {
  rpc: env.VANTYX_RPC || "https://rpc.mainnet.chain.robinhood.com",
  chainId: Number(env.VANTYX_CHAIN_ID || 4663),
  usdg: env.VANTYX_USDG || "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168",
  port: Number(env.PORT || 5893),
  host: env.HOST || "127.0.0.1",
  dataDir: resolve(env.VANTYX_DATA || (env.VANTYX_CLI ? join(homedir(), ".vantyx") : "./data")),
  relayerKey: env.VANTYX_RELAYER_KEY || "",
  guardianKey: env.VANTYX_GUARDIAN_KEY || "",
  pollMs: Number(env.VANTYX_POLL_MS || 4000),
};
mkdirSync(CONFIG.dataDir, { recursive: true, mode: 0o700 });
