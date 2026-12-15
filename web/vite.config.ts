import path from "path";
import type { Plugin } from "vite";
import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

function reclaimVerifyPlugin(): Plugin {
  const rootDir = path.resolve(__dirname, "..");
  const servicePath = path.resolve(rootDir, "scripts/reclaim-service.ts");

  return {
    name: "reclaim-zktls-middleware",
    configureServer(server) {
      server.middlewares.use("/api/reclaim/config", async (_req, res) => {
        try {
          const mod = await server.ssrLoadModule(servicePath);
          const creds = mod.loadReclaimCredentials(rootDir);
          res.setHeader("Content-Type", "application/json");
          res.end(
            JSON.stringify({
              orgId: mod.RECLAIM_ORG_ID,
              programId: mod.TREA_HEDGE_PROGRAM_ID,
              liveConfigured: creds.liveConfigured,
              defaultMode: creds.defaultMode,
            })
          );
        } catch (err: any) {
          res.statusCode = 500;
          res.setHeader("Content-Type", "application/json");
          res.end(JSON.stringify({ error: err?.message || "Failed to load Reclaim config" }));
        }
      });

      server.middlewares.use("/api/reclaim/verify", async (req, res) => {
        if (req.method !== "POST") {
          res.statusCode = 405;
          res.end(JSON.stringify({ error: "Method not allowed" }));
          return;
        }
        try {
          const chunks: Buffer[] = [];
          for await (const chunk of req) {
            chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
          }
          const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
          const mod = await server.ssrLoadModule(servicePath);
          const result = await mod.verifyWithReclaim({
            ...body,
            rootDir,
          });
          res.setHeader("Content-Type", "application/json");
          res.end(JSON.stringify(result));
        } catch (err: any) {
          res.statusCode = 400;
          res.setHeader("Content-Type", "application/json");
          res.end(JSON.stringify({ error: err?.message || "Reclaim verification failed" }));
        }
      });
    },
  };
}

export default defineConfig(({ mode }) => {
  const rootEnv = loadEnv(mode, path.resolve(__dirname, ".."), "");
  const heliusHost = (rootEnv.HELIUS_URL || process.env.HELIUS_URL || "devnet.helius-rpc.com")
    .replace(/^https?:\/\//i, "")
    .replace(/^wss?:\/\//i, "")
    .replace(/\/+$/, "");
  const heliusApiKey = (rootEnv.HELIUS_API_KEY || process.env.HELIUS_API_KEY || "").trim();
  const heliusQuery = heliusApiKey ? `/?api-key=${heliusApiKey}` : "/";

  return {
    plugins: [react(), tailwindcss(), reclaimVerifyPlugin()],
    server: {
      proxy: {
        "/api/solana-rpc": {
          target: "http://127.0.0.1:8899",
          changeOrigin: true,
          rewrite: () => "/",
        },
        // Helius Devnet RPC + WebSocket proxy (reads HELIUS_URL & HELIUS_API_KEY from root .env)
        "/api/devnet-rpc": {
          target: `https://${heliusHost}`,
          changeOrigin: true,
          ws: true,
          rewrite: () => heliusQuery,
        },
      },
    },
    resolve: {
      alias: {
        events: "events",
      },
    },
    define: {
      "process.env": {},
      global: "globalThis",
    },
    build: {
      rollupOptions: {
        output: {
          manualChunks: {
            "vendor-charts": ["lightweight-charts"],
            "vendor-supabase": ["@supabase/supabase-js"],
            "vendor-solana": ["@solana/web3.js"],
          },
        },
      },
    },
  };
});
