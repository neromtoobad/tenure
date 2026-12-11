// Hosted twin of the dev server's /config.json (see vite.config.ts). A hosted
// site has no local devnet, so it always reads CARDANO_NETWORK through Demeter.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

export function GET(): Response {
  const network = (process.env.CARDANO_NETWORK || "preprod").trim();
  if (!process.env.DEMETER_API_KEY) return Response.json({ error: "DEMETER_API_KEY is not set on this deployment" }, { status: 503 });
  const path = join(process.cwd(), "campaigns", `${network}.json`);
  const campaign = existsSync(path) ? JSON.parse(readFileSync(path, "utf-8")) : null;
  return Response.json({ network, devnet: false, faucet: false, campaign }, { headers: { "cache-control": "no-store" } });
}
