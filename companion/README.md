# vantyx-cli

The online half of [Vantyx](https://vantyxvault.com): relayer, agents, guardian and a local dashboard for a Vantyx vault on Robinhood Chain. The vault's keys stay on your offline machine; this tool only relays what the vault signed and runs online keys that can pay gas, spend inside an allowance, or evacuate to the address your vault fixed.

```bash
npx vantyx-cli companion                 # dashboard on http://127.0.0.1:5893
npx vantyx-cli status <vault>            # mode, counters and balance from Robinhood Chain
npx vantyx-cli submit frames.txt         # relay an action signed by the offline vault
npx vantyx-cli agent new <vault> x402 --max 1
npx vantyx-cli guardian <vault> --max-single 1000
```

Set `VANTYX_RELAYER_KEY` and `VANTYX_GUARDIAN_KEY` (online keys with a little ETH for gas). Data lives in `~/.vantyx`. Requires Node 22 or newer.

Source and the offline desktop app: https://github.com/vantyxvault/vantyx
