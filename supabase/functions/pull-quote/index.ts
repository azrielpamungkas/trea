import crypto from "node:crypto";
import { Buffer } from "node:buffer";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
};

const TREA_ORACLE_DOMAIN = Buffer.from("TREA_ORACLE_V1");
const BASE58_ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

function encodeBase58(bytes: Uint8Array): string {
  const digits = [0];
  for (let i = 0; i < bytes.length; i++) {
    let carry = bytes[i];
    for (let j = 0; j < digits.length; j++) {
      carry += digits[j] << 8;
      digits[j] = carry % 58;
      carry = (carry / 58) | 0;
    }
    while (carry > 0) {
      digits.push(carry % 58);
      carry = (carry / 58) | 0;
    }
  }
  let out = "";
  for (let i = 0; i < bytes.length && bytes[i] === 0; i++) out += "1";
  for (let i = digits.length - 1; i >= 0; i--) out += BASE58_ALPHABET[digits[i]];
  return out;
}

function loadSignerFromEnv(): { privKey: crypto.KeyObject; signerPubkey: string } {
  const raw = (Deno.env.get("TREA_ORACLE_SIGNER_SECRET") || "").trim();
  if (!raw) {
    throw new Error("TREA_ORACLE_SIGNER_SECRET secret is not configured in Supabase.");
  }
  const secretArr = JSON.parse(raw) as number[];
  if (!Array.isArray(secretArr) || secretArr.length !== 64) {
    throw new Error("TREA_ORACLE_SIGNER_SECRET must be a 64-byte JSON array.");
  }
  const secretBytes = Uint8Array.from(secretArr);
  const seed = Buffer.from(secretBytes.subarray(0, 32));
  const pubBytes = secretBytes.subarray(32, 64);
  const pkcs8Prefix = Buffer.from("302e020100300506032b657004220420", "hex");
  const privKey = crypto.createPrivateKey({
    key: Buffer.concat([pkcs8Prefix, seed]),
    format: "der",
    type: "pkcs8",
  });
  return { privKey, signerPubkey: encodeBase58(pubBytes) };
}

async function fetchCoinGeckoUsd(cgId: string, cgKey: string): Promise<number> {
  const url = `https://pro-api.coingecko.com/api/v3/simple/price?ids=${encodeURIComponent(cgId)}&vs_currencies=usd`;
  const res = await fetch(url, {
    headers: {
      accept: "application/json",
      "x-cg-pro-api-key": cgKey,
    },
  });
  if (!res.ok) {
    throw new Error(`CoinGecko API returned HTTP ${res.status}`);
  }
  const data = (await res.json()) as Record<string, { usd?: number }>;
  const px = Number(data?.[cgId]?.usd);
  if (!Number.isFinite(px) || px <= 0) {
    throw new Error(`No CoinGecko price for ${cgId}`);
  }
  return px;
}

async function getChainUnixSec(rpcUrl: string): Promise<number> {
  try {
    const clockRes = await fetch(rpcUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "getAccountInfo",
        params: ["SysvarC1ock11111111111111111111111111111111", { encoding: "base64", commitment: "processed" }],
      }),
    });
    const clockJson = (await clockRes.json()) as { result?: { value?: { data?: [string, string] } } };
    const b64 = clockJson.result?.value?.data?.[0];
    if (b64) {
      const buf = Buffer.from(b64, "base64");
      if (buf.length >= 40) {
        return Number(buf.readBigInt64LE(32));
      }
    }
  } catch {
    // Fallback to wall-clock unix seconds
  }
  return Math.floor(Date.now() / 1000);
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  try {
    const cgKey = Deno.env.get("COINGECKO_API_KEY") || "";
    if (!cgKey) {
      return new Response(
        JSON.stringify({ error: "COINGECKO_API_KEY secret is not configured in Supabase." }),
        { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    const url = new URL(req.url);
    const cgId = (url.searchParams.get("cgId") || "").trim().toLowerCase();
    if (!cgId || !/^[a-z0-9-]+$/.test(cgId)) {
      return new Response(
        JSON.stringify({ error: "Invalid cgId" }),
        { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    const { privKey, signerPubkey } = loadSignerFromEnv();
    const rpcUrl = Deno.env.get("SOLANA_RPC_URL") || "https://api.devnet.solana.com";

    const [priceUsd, publishTime] = await Promise.all([
      fetchCoinGeckoUsd(cgId, cgKey),
      getChainUnixSec(rpcUrl),
    ]);

    const feedId = crypto.createHash("sha256").update(cgId).digest();
    const priceE8 = BigInt(Math.round(priceUsd * 1e8));
    const priceBuf = Buffer.alloc(8);
    priceBuf.writeBigInt64LE(priceE8, 0);
    const tsBuf = Buffer.alloc(8);
    tsBuf.writeBigInt64LE(BigInt(publishTime), 0);

    const msgHash = crypto
      .createHash("sha256")
      .update(Buffer.concat([TREA_ORACLE_DOMAIN, feedId, priceBuf, tsBuf]))
      .digest();
    const signature = crypto.sign(null, msgHash, privKey);

    return new Response(
      JSON.stringify({
        cgId,
        priceUsd,
        priceE8: priceE8.toString(),
        publishTime,
        feedIdHex: feedId.toString("hex"),
        msgHashHex: msgHash.toString("hex"),
        signatureHex: Buffer.from(signature).toString("hex"),
        signerPubkey,
      }),
      { status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" } }
    );
  } catch (err) {
    return new Response(
      JSON.stringify({ error: err instanceof Error ? err.message : String(err) }),
      { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } }
    );
  }
});
