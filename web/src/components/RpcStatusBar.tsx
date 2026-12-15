import { useEffect, useState } from "react";
import { getActiveRpcPreset, RPC_PRESETS, setActiveRpcPreset, SOLANA_RPC_URL } from "../config";
import { CoinGeckoAttribution, Select } from "./ui";

type RpcHealth = "checking" | "online" | "offline";

export function RpcStatusBar() {
  const active = getActiveRpcPreset();
  const [health, setHealth] = useState<RpcHealth>("checking");
  const [latencyMs, setLatencyMs] = useState<number | null>(null);

  useEffect(() => {
    let cancelled = false;
    async function checkRpc() {
      const start = performance.now();
      try {
        const res = await fetch(SOLANA_RPC_URL, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getSlot" }),
          signal: AbortSignal.timeout(8000),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const json = (await res.json()) as { result?: number; error?: unknown };
        if (json.error || typeof json.result !== "number") throw new Error("RPC error");
        if (!cancelled) {
          setLatencyMs(Math.round(performance.now() - start));
          setHealth("online");
        }
      } catch {
        if (!cancelled) {
          setLatencyMs(null);
          setHealth("offline");
        }
      }
    }

    checkRpc();
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") checkRpc();
    }, 45000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, []);

  const handleSwitch = (id: string) => {
    if (id === active.id) return;
    setActiveRpcPreset(id);
    window.location.reload();
  };

  const dotClass =
    health === "online"
      ? "bg-long shadow-[0_0_8px_rgba(80,210,193,0.7)]"
      : health === "offline"
      ? "bg-short shadow-[0_0_8px_rgba(237,112,136,0.7)]"
      : "bg-amber animate-pulse";

  const statusLabel =
    health === "online"
      ? latencyMs !== null
        ? `Online · ${latencyMs}ms`
        : "Online"
      : health === "offline"
      ? "Offline"
      : "Checking...";
  return (
    <div className="relative z-20 flex w-full items-center justify-between border-t border-border bg-panel shadow-[0_-8px_24px_rgba(0,0,0,0.45)]">
      <div className="flex items-center gap-2 px-3 py-1.5 text-xs text-ink backdrop-blur-md">
      <span className="flex items-center gap-1.5">
        <span className={`h-2 w-2 rounded-full ${dotClass}`} />
        <span className="font-medium text-muted">{statusLabel}</span>
      </span>
      <span className="h-3 w-px bg-border" />
      <Select
        aria-label="Active Solana RPC"
        value={active.id}
        onChange={handleSwitch}
        size="sm"
        variant="ghost"
        align="right"
        menuMinWidth={160}
        options={RPC_PRESETS.map((preset) => ({ value: preset.id, label: preset.label }))}
        className="px-1.5 py-0.5 font-medium text-mint"
      />
      </div>
      <div className="hidden items-center px-3 py-1.5 sm:flex">
        <CoinGeckoAttribution prefix="Data provided by" className="font-sans" />
      </div>
    </div>
  );
}
