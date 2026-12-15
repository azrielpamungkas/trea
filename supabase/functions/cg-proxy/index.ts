const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

const ALLOWED_PREFIXES = [
  "/global",
  "/news",
  "/insights",
  "/search/trending",
  "/simple/price",
  "/simple/token_price/",
  "/coins/top_gainers_losers",
  "/coins/",
  "/derivatives",
  "/onchain/wallets/",
  "/onchain/networks/solana/",
  "/onchain/search/",
];

function isSafePath(path: string): boolean {
  if (!path.startsWith("/") || path.includes("..") || path.includes("\\") || path.includes("%")) {
    return false;
  }
  return ALLOWED_PREFIXES.some((prefix) => path === prefix || path.startsWith(prefix));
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

    const body = req.method === "POST" ? await req.json().catch(() => ({})) : {};
    const url = new URL(req.url);
    const cgPath = String(body.path || url.searchParams.get("path") || "");
    const params = (body.params && typeof body.params === "object" ? body.params : {}) as Record<string, string>;

    if (!isSafePath(cgPath)) {
      return new Response(
        JSON.stringify({ error: "Path not in CoinGecko allowlist", path: cgPath }),
        { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    const upstream = new URL(`https://pro-api.coingecko.com/api/v3${cgPath}`);
    for (const [k, v] of Object.entries(params)) {
      if (v !== undefined && v !== null) upstream.searchParams.set(k, String(v));
    }

    const res = await fetch(upstream.toString(), {
      headers: {
        accept: "application/json",
        "x-cg-pro-api-key": cgKey,
      },
    });

    const data = await res.json().catch(() => ({}));
    const callId = `cg-${crypto.randomUUID().slice(0, 8)}`;

    return new Response(
      JSON.stringify({ callId, status: res.status, endpoint: cgPath, data }),
      { status: res.status, headers: { ...corsHeaders, "Content-Type": "application/json" } }
    );
  } catch (err) {
    return new Response(
      JSON.stringify({ error: String(err instanceof Error ? err.message : err) }),
      { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } }
    );
  }
});
