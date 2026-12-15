import React, { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { useWallet } from "@solana/wallet-adapter-react";
import { fetchCoinGeckoCatalog, type CoinGeckoMarketAsset } from "../../lib/coingecko";
import { fetchUserFavorites, saveUserFavorites } from "../../lib/supabase";
import { SearchIcon, TokenBadge } from "../ui/Icons";

export interface TickerOption {
  symbol: string;
  pair: string;
  badge: string;
  image?: string;
  category: "Crypto" | "xStocks" | "Outcomes";
  leverageLabel: string;
  venue: string;
}

const DEFAULT_TICKERS: TickerOption[] = [
  { symbol: "SOL", pair: "SOL-PERP", badge: "sol", category: "Crypto", leverageLabel: "20x", venue: "TreaPerps" },
  { symbol: "BTC", pair: "BTC-PERP", badge: "btc", category: "Crypto", leverageLabel: "20x", venue: "TreaPerps" },
  { symbol: "ETH", pair: "ETH-PERP", badge: "eth", category: "Crypto", leverageLabel: "20x", venue: "TreaPerps" },
];

export const PRIMARY_TABS = ["Favorites", "All", "Futures", "xStocks", "Prediction"] as const;
export type PrimaryTab = (typeof PRIMARY_TABS)[number];

export function filterTickerOptions(params: {
  items: TickerOption[];
  activeTab: PrimaryTab;
  favorites: string[];
  query: string;
  sortAsc: boolean;
}): TickerOption[] {
  const q = params.query.trim().toLowerCase();
  const list = params.items.filter((item) => {
    if (params.activeTab === "Favorites" && !params.favorites.includes(item.symbol)) return false;
    if (params.activeTab === "Futures" && item.category !== "Crypto") return false;
    if (params.activeTab === "xStocks" && item.category !== "xStocks") return false;
    if (params.activeTab === "Prediction" && item.category !== "Outcomes") return false;
    if (!q) return true;
    return (
      item.symbol.toLowerCase().includes(q) ||
      item.pair.toLowerCase().includes(q) ||
      item.venue.toLowerCase().includes(q)
    );
  });
  return params.sortAsc ? [...list].sort((a, b) => a.pair.localeCompare(b.pair)) : list;
}

interface TickerSelectorPopoverProps {
  open: boolean;
  anchorRef?: React.RefObject<HTMLElement | null>;
  currentSymbol: string;
  outcomeOptions?: TickerOption[];
  onClose: () => void;
  onSelect: (symbol: string) => void;
}

export function TickerSelectorPopover({
  open,
  anchorRef,
  currentSymbol,
  outcomeOptions = [],
  onClose,
  onSelect,
}: TickerSelectorPopoverProps) {
  const { publicKey } = useWallet();
  const mainWallet = publicKey?.toBase58() ?? "";
  const [query, setQuery] = useState("");
  const [activeTab, setActiveTab] = useState<PrimaryTab>("All");
  const [favorites, setFavorites] = useState<string[]>([]);
  const [sortAsc, setSortAsc] = useState(false);
  const [catalog, setCatalog] = useState<CoinGeckoMarketAsset[]>([]);
  const [pos, setPos] = useState<{ top: number; left: number }>({ top: 96, left: 16 });

  useEffect(() => {
    if (!open) return;
    let active = true;
    fetchCoinGeckoCatalog()
      .then((items) => {
        if (active && items.length > 0) setCatalog(items);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [open]);

  useEffect(() => {
    let active = true;
    if (!mainWallet) {
      setFavorites([]);
      return;
    }
    fetchUserFavorites(mainWallet).then((rows) => {
      if (active) setFavorites(rows);
    });
    return () => {
      active = false;
    };
  }, [mainWallet]);

  useEffect(() => {
    if (!open) return;
    const updatePos = () => {
      const rect = anchorRef?.current?.getBoundingClientRect();
      if (rect) {
        setPos({
          top: rect.bottom + 4,
          left: Math.max(8, Math.min(rect.left, window.innerWidth - 340)),
        });
      }
    };
    updatePos();
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("resize", updatePos);
    window.addEventListener("scroll", updatePos, true);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("resize", updatePos);
      window.removeEventListener("scroll", updatePos, true);
    };
  }, [open, anchorRef, onClose]);

  const toggleFav = (e: React.MouseEvent, symbol: string) => {
    e.stopPropagation();
    setFavorites((prev) => {
      const next = prev.includes(symbol) ? prev.filter((s) => s !== symbol) : [...prev, symbol];
      if (mainWallet) {
        void saveUserFavorites(mainWallet, next);
      }
      return next;
    });
  };

  const catalogTickers: TickerOption[] = useMemo(() => {
    if (catalog.length === 0) return DEFAULT_TICKERS;
    return catalog.map((c) => ({
      symbol: c.id,
      pair: `${c.symbol}-PERP`,
      badge: c.symbol.toLowerCase(),
      image: c.image,
      category: c.category === "STOCK" ? "xStocks" : "Crypto",
      leverageLabel: "20x",
      venue: "TreaPerps",
    }));
  }, [catalog]);

  const filtered = useMemo(
    () =>
      filterTickerOptions({
        items: [...catalogTickers, ...outcomeOptions],
        activeTab,
        favorites,
        query,
        sortAsc,
      }),
    [query, activeTab, favorites, sortAsc, outcomeOptions, catalogTickers]
  );

  if (!open) return null;

  const content = (
    <>
      <div className="fixed inset-0 z-[9998]" onClick={onClose} aria-hidden="true" />
      <div
        style={{ top: pos.top, left: pos.left }}
        className="fixed z-[9999] w-[min(720px,92vw)] rounded-b-2xl rounded-tr-2xl border border-border bg-panel text-xs text-ink shadow-2xl select-none"
      >
        {/* Search Input */}
        <div className="p-3 pb-2">
          <div className="flex items-center gap-2 rounded-lg bg-card px-3 py-2 text-muted">
            <SearchIcon size={14} />
            <input
              type="text"
              autoFocus
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search"
              className="w-full bg-transparent text-xs text-ink placeholder-muted/60 outline-none"
            />
          </div>
        </div>

        {/* Primary Tabs + Sort */}
        <div className="flex items-center justify-between border-b border-border px-3">
          <div className="flex items-center gap-5">
            {PRIMARY_TABS.map((tab) => (
              <button
                key={tab}
                type="button"
                onClick={() => setActiveTab(tab)}
                className={`cursor-pointer border-b-2 py-2 text-xs font-medium transition ${
                  activeTab === tab
                    ? "border-gold-ink text-ink"
                    : "border-transparent text-muted hover:text-ink"
                }`}
              >
                {tab}
              </button>
            ))}
          </div>
          <button
            type="button"
            onClick={() => setSortAsc((s) => !s)}
            className="inline-flex cursor-pointer items-center gap-1 rounded bg-card px-2.5 py-1 text-[11px] text-muted hover:text-ink"
          >
            <span>Sort{sortAsc ? " A-Z" : ""}</span>
            <svg className="h-2.5 w-2.5" viewBox="0 0 10 6" fill="currentColor" aria-hidden="true">
              <path d="M0 0h10L5 6z" />
            </svg>
          </button>
        </div>

        {/* Table Header */}
        <div className="grid grid-cols-12 px-3 pt-2.5 pb-1.5 text-[11px] text-muted">
          <div className="col-span-6">Symbols</div>
          <div className="col-span-3 text-right">Category</div>
          <div className="col-span-3 text-right">Venue</div>
        </div>

        {/* Market Rows */}
        <div className="max-h-72 overflow-y-auto pb-2">
          {filtered.map((item) => {
            const isFav = favorites.includes(item.symbol);
            const isSelected = currentSymbol
              .toUpperCase()
              .startsWith(item.symbol.replace(/x$/i, "").toUpperCase());
            return (
              <div
                key={item.symbol}
                onClick={() => {
                  onSelect(item.symbol);
                  onClose();
                }}
                className={`grid cursor-pointer grid-cols-12 items-center px-3 py-2 transition hover:bg-white/[0.04] ${
                  isSelected ? "bg-white/[0.03]" : ""
                }`}
              >
                <div className="col-span-6 flex items-center gap-2.5">
                  <button
                    type="button"
                    onClick={(e) => toggleFav(e, item.symbol)}
                    className="cursor-pointer text-muted hover:text-gold-ink"
                    aria-label={`Favorite ${item.symbol}`}
                  >
                    <svg
                      className="h-3.5 w-3.5"
                      viewBox="0 0 24 24"
                      fill={isFav ? "var(--accent-primary)" : "none"}
                      stroke={isFav ? "var(--accent-primary)" : "currentColor"}
                      strokeWidth="1.8"
                    >
                      <polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2" />
                    </svg>
                  </button>
                  {item.image ? (
                    <img
                      src={item.image}
                      alt={item.pair}
                      className="h-5 w-5 shrink-0 rounded-full border border-border object-cover"
                    />
                  ) : (
                    <TokenBadge symbol={item.badge} size={20} />
                  )}
                  <div>
                    <p className="font-medium text-ink">{item.pair}</p>
                    <span className="rounded bg-white/10 px-1 py-0.5 text-[10px] text-muted">
                      {item.leverageLabel}
                    </span>
                  </div>
                </div>
                <div className="col-span-3 text-right text-ink">
                  {item.category}
                </div>
                <div className="col-span-3 text-right font-mono text-[11px] text-ink">
                  {item.venue}
                </div>
              </div>
            );
          })}
          {filtered.length === 0 && (
            <div className="px-3 py-6 text-center text-xs text-muted">
              No matching markets found.
            </div>
          )}
        </div>

        <div className="flex items-center justify-between border-t border-border px-3 py-2 text-[11px] text-muted">
          <span>Click a market to switch</span>
          <span className="font-mono">Esc Close</span>
        </div>
      </div>
    </>
  );

  return typeof document !== "undefined" ? createPortal(content, document.body) : content;
}
