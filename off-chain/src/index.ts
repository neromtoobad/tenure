// Library entry point: the framework-agnostic core, importable from a backend
// or a frontend:
//
//   import { TenureContract, CampaignSettings } from "tenure-off-chain";
//
// Node-only helpers (environment, wallet from a mnemonic, persisting the
// campaign deployment) live behind "tenure-off-chain/node" so they never reach
// a browser bundle.
export * from "./contract.js";
export * from "./settings.js";
export * from "./terms.js";
export * from "./demo.js";
export * from "./report.js";
