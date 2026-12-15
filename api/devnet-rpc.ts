export default async function handler(req: any, res: any) {
  if (req.method === "OPTIONS") {
    res.status(204).end();
    return;
  }
  if (req.method !== "POST") {
    res.status(405).json({ error: "Method not allowed" });
    return;
  }

  const host = (process.env.HELIUS_URL || "devnet.helius-rpc.com")
    .trim()
    .replace(/^https?:\/\//i, "")
    .replace(/^wss?:\/\//i, "")
    .replace(/\/+$/, "");
  const apiKey = (process.env.HELIUS_API_KEY || "").trim();
  const targetUrl = apiKey ? `https://${host}/?api-key=${apiKey}` : "https://api.devnet.solana.com";

  try {
    const body = typeof req.body === "string" ? req.body : JSON.stringify(req.body ?? {});
    const upstream = await fetch(targetUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body,
    });
    const text = await upstream.text();
    res.status(upstream.status);
    res.setHeader("Content-Type", upstream.headers.get("content-type") || "application/json");
    res.send(text);
  } catch (err: any) {
    res.status(502).json({
      jsonrpc: "2.0",
      error: { code: -32603, message: err?.message || "Helius RPC proxy error" },
      id: null,
    });
  }
}
