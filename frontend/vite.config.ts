import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";
import { nodePolyfills } from "vite-plugin-node-polyfills";

// The dev server is also the app's gateway to the chain. It reads the shared
// ../.env on every request (the cardano-init connection seam), so starting or
// stopping a local devnet switches the app without a restart:
//
//   INDEXER_URL set   → /chain proxies the local devnet's Blockfrost-style API
//                       and /devnet-admin its faucet (YACI_ADMIN_URL).
//   INDEXER_URL blank → /chain proxies Demeter's Blockfrost-compatible API for
//                       CARDANO_NETWORK, with DEMETER_API_KEY from .env.local.
//                       The key stays on this machine; the browser never sees it.

const root = resolve(__dirname, "..");

function readEnvFile(path: string): Record<string, string> {
  if (!existsSync(path)) return {};
  const out: Record<string, string> = {};
  for (const line of readFileSync(path, "utf-8").split("\n")) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/.exec(line);
    if (m) out[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
  return out;
}

type Upstream = { network: string; devnet: boolean; chain: string; admin?: string };

function upstream(): Upstream {
  const shared = readEnvFile(resolve(root, ".env"));
  const local = { ...readEnvFile(resolve(__dirname, ".env.local")), ...process.env } as Record<string, string | undefined>;
  const network = (shared.CARDANO_NETWORK || "preview").trim();
  const indexer = (shared.INDEXER_URL || "").trim();
  if (indexer) {
    return { network, devnet: true, chain: indexer.replace(/\/$/, ""), admin: (shared.YACI_ADMIN_URL || "").trim() || undefined };
  }
  const key = (local.DEMETER_API_KEY || "").trim();
  if (!key) throw new Error("No chain: start a devnet (just -f devnet/Justfile dev) or set DEMETER_API_KEY in frontend/.env.local");
  return { network, devnet: false, chain: `https://${key}.cardano-${network}.blockfrost-m1.demeter.run/api/v0` };
}

function campaignFor(network: string): unknown {
  const path = resolve(__dirname, "campaigns", `${network}.json`);
  return existsSync(path) ? JSON.parse(readFileSync(path, "utf-8")) : null;
}

function chainGateway(): Plugin {
  const forward = async (target: string, req: import("node:http").IncomingMessage, res: import("node:http").ServerResponse) => {
    const body = req.method === "GET" || req.method === "HEAD" ? undefined : await new Promise<Buffer>((ok) => {
      const parts: Buffer[] = [];
      req.on("data", (c) => parts.push(c));
      req.on("end", () => ok(Buffer.concat(parts)));
    });
    const headers: Record<string, string> = {};
    if (req.headers["content-type"]) headers["content-type"] = String(req.headers["content-type"]);
    try {
      const r = await fetch(target, { method: req.method, headers, body });
      res.statusCode = r.status;
      const type = r.headers.get("content-type");
      if (type) res.setHeader("content-type", type);
      res.end(Buffer.from(await r.arrayBuffer()));
    } catch (e) {
      res.statusCode = 502;
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ error: "upstream unreachable", message: String(e) }));
    }
  };
  return {
    name: "tenure-chain-gateway",
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        const url = req.url ?? "";
        try {
          if (url === "/config.json") {
            const u = upstream();
            res.setHeader("content-type", "application/json");
            res.end(JSON.stringify({ network: u.network, devnet: u.devnet, faucet: Boolean(u.admin), campaign: campaignFor(u.devnet ? "devnet" : u.network) }));
            return;
          }
          if (url.startsWith("/chain/")) return forward(`${upstream().chain}/${url.slice("/chain/".length)}`, req, res);
          if (url.startsWith("/devnet-admin/")) {
            const u = upstream();
            if (!u.admin) { res.statusCode = 404; res.end(); return; }
            return forward(`${u.admin}/${url.slice("/devnet-admin/".length)}`, req, res);
          }
        } catch (e) {
          res.statusCode = 503;
          res.setHeader("content-type", "application/json");
          res.end(JSON.stringify({ error: String(e instanceof Error ? e.message : e) }));
          return;
        }
        next();
      });
    },
  };
}

// The off-chain library is linked from ../off-chain, whose files resolve their
// imports from its own node_modules. Use one copy of Mesh, and point the
// polyfill shims the plugin injects into those files at this package's copy.
const shim = (name: string) => resolve(__dirname, "node_modules/vite-plugin-node-polyfills/shims", name);

export default defineConfig({
  resolve: {
    dedupe: ["@meshsdk/core", "@meshsdk/common", "@meshsdk/core-cst", "@meshsdk/transaction", "@meshsdk/wallet", "@meshsdk/provider", "react", "react-dom"],
    alias: {
      "vite-plugin-node-polyfills/shims/buffer": shim("buffer"),
      "vite-plugin-node-polyfills/shims/global": shim("global"),
      "vite-plugin-node-polyfills/shims/process": shim("process"),
    },
  },
  plugins: [react(), nodePolyfills({ include: ["buffer", "crypto", "stream", "util", "events", "process"] }), chainGateway()],
  server: { port: 5178, strictPort: true },
  optimizeDeps: { esbuildOptions: { target: "es2022" } },
  // Some of Mesh's CommonJS dependencies (@harmoniclabs/cbor) require each
  // other in a cycle; strictRequires keeps their load order as in Node, or
  // the production bundle fails with "Class extends value undefined".
  build: { target: "es2022", commonjsOptions: { strictRequires: true } },
});
