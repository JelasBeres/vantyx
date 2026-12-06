// Copies the compiled VantyxVault ABI and bytecode from the Foundry build into abi/ (run after `forge build`).
import { readFileSync, writeFileSync } from "node:fs";
const out = JSON.parse(readFileSync(new URL("../../contracts/out/VantyxVault.sol/VantyxVault.json", import.meta.url)));
writeFileSync(new URL("../abi/VantyxVault.json", import.meta.url), JSON.stringify({ abi: out.abi, bytecode: out.bytecode.object }, null, 1));
console.log("abi/VantyxVault.json written");
