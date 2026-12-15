import React, { useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Connection } from "@solana/web3.js";
import { useWallet } from "@solana/wallet-adapter-react";
import { getTradingKeypair } from "../lib/tradingAccount";
import { useAppStore } from "../store/useAppStore";
import { SOLANA_RPC_URL } from "../config";
import {
  decodeMarketName,
  isMarketTradeable,
  marketState,
  type MarketListItem,
} from "../lib/predictive";
import { fetchMarketRulesMap, type MarketRuleInfo } from "../lib/trea-hedge";
import { fetchCoinGeckoSpotPrices } from "../lib/coingecko";
import {
  useChainNowQuery,
  usePmAmmClient,
  usePmAmmMarketsQuery,
} from "../hooks/queries/usePmAmmQueries";
import { Button, EmptyState, Tabs } from "../components/ui";
import { PageContainer } from "../components/layout/PageContainer";
import { FeaturedOutcomeHero } from "../components/outcomes/FeaturedOutcomeHero";
import { OutcomeCategorySection } from "../components/outcomes/OutcomeCategorySection";
import { PmAmmOutcomeCardSkeleton } from "../components/outcomes/PmAmmOutcomeCard.skeleton";
import { ROUTES } from "../router";
import {
  type AssetFilter,
  classifyOutcomeMarket,
  matchesAssetFilter,
} from "../lib/outcomeCategories";

export function TrySandboxView() {
  const navigate = useNavigate();
  const wallet = useWallet();
  const sessionVersion = useAppStore((s) => s.sessionVersion);
  const agentWallet = useAppStore((s) => s.agentWallet);
  const ownerAddress = wallet.publicKey?.toBase58() || agentWallet?.ownerAddress || "";
  const connection = useMemo(() => new Connection(SOLANA_RPC_URL, "confirmed"), []);
  const tradingKeypair = useMemo(
    () => getTradingKeypair(ownerAddress),
    [ownerAddress, sessionVersion]
  );
  const client = usePmAmmClient(connection, tradingKeypair);

  const [filterMode, setFilterMode] = useState<"live" | "all">("live");
  const [assetFilter, setAssetFilter] = useState<AssetFilter>("ALL");
  const [heroIndex, setHeroIndex] = useState(0);
  const [nowSec, setNowSec] = useState<number>(() => Math.floor(Date.now() / 1000));
  const [rulesMap, setRulesMap] = useState<Map<string, MarketRuleInfo>>(new Map());
  const [spotPrices, setSpotPrices] = useState<Record<string, number>>({});

  useEffect(() => {
    const timer = setInterval(() => setNowSec(Math.floor(Date.now() / 1000)), 1000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    fetchMarketRulesMap(connection).then(setRulesMap).catch(() => {});
    fetchCoinGeckoSpotPrices().then(setSpotPrices).catch(() => {});
  }, [connection]);

  const { data: allMarkets = [], isLoading: marketsLoading } = usePmAmmMarketsQuery(client, {
    refetchInterval: 30_000,
  });
  const { data: chainNow } = useChainNowQuery(connection, { refetchInterval: 30_000 });
  const effectiveNow = Math.max(chainNow ?? 0, nowSec);

  const liveMarkets = useMemo(
    () => allMarkets.filter((m) => isMarketTradeable(m.account, chainNow)),
    [allMarkets, chainNow]
  );
  const baseMarkets = filterMode === "live" ? liveMarkets : allMarkets;

  const filteredMarkets = useMemo(() => {
    return baseMarkets.filter((m) => {
      const addr = m.publicKey.toBase58();
      const title = decodeMarketName(m.account.name as any, addr.slice(0, 8));
      return matchesAssetFilter(title, assetFilter);
    });
  }, [baseMarkets, assetFilter]);

  const featuredCandidates = useMemo(() => {
    return filteredMarkets
      .map((m) => ({ m, st: marketState(m.account, effectiveNow) }))
      .filter(({ st }) => !st.resolved && !st.expired && st.secondsLeft > 0)
      .sort((a, b) => a.st.secondsLeft - b.st.secondsLeft)
      .slice(0, 5)
      .map((x) => x.m);
  }, [filteredMarkets, effectiveNow]);

  useEffect(() => {
    setHeroIndex(0);
  }, [assetFilter, filterMode]);

  const safeHeroIdx = featuredCandidates.length > 0 ? Math.min(heroIndex, featuredCandidates.length - 1) : 0;
  const heroMarket = featuredCandidates[safeHeroIdx] ?? null;

  const groupedSections = useMemo(() => {
    const crypto: MarketListItem[] = [];
    const stock: MarketListItem[] = [];
    const event: MarketListItem[] = [];
    for (const m of filteredMarkets) {
      const title = decodeMarketName(m.account.name as any, m.publicKey.toBase58().slice(0, 8));
      const cat = classifyOutcomeMarket(title);
      if (cat === "CRYPTO") crypto.push(m);
      else if (cat === "STOCK") stock.push(m);
      else event.push(m);
    }
    return { crypto, stock, event };
  }, [filteredMarkets]);

  const handleOpenMarket = (addr: string, side?: "yes" | "no") => {
    if (side) {
      navigate(`${ROUTES.outcomes}/${addr}`, { state: { side } });
    } else {
      navigate(`${ROUTES.outcomes}/${addr}`);
    }
  };

  const heroAddr = heroMarket?.publicKey.toBase58() ?? "";
  const heroRule = heroAddr ? rulesMap.get(heroAddr) ?? null : null;
  const heroLiveSpot = heroRule?.asset ? spotPrices[heroRule.asset.toUpperCase()] ?? null : null;

  return (
    <PageContainer data-component="OutcomesPage" className="space-y-6 py-5">
      <div
        data-component="OutcomesFilterBar"
        className="flex flex-wrap items-center justify-between gap-3 border-b border-border pb-3"
      >
        <div className="flex flex-wrap items-center gap-1">
          {(["ALL", "CRYPTO", "STOCK", "EVENT"] as AssetFilter[]).map((tab) => {
            const label =
              tab === "ALL"
                ? "All"
                : tab === "CRYPTO"
                ? "Crypto"
                : tab === "STOCK"
                ? "Stocks"
                : tab === "EVENT"
                ? "Events"
                : tab;
            const active = assetFilter === tab;
            return (
              <button
                key={tab}
                type="button"
                onClick={() => setAssetFilter(tab)}
                className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                  active ? "bg-surface text-ink" : "text-muted hover:text-ink"
                }`}
              >
                {label}
              </button>
            );
          })}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Tabs
            value={filterMode}
            onChange={(v) => setFilterMode(v as "live" | "all")}
            items={[
              { value: "live", label: `Live (${liveMarkets.length})` },
              { value: "all", label: `All (${allMarkets.length})` },
            ]}
          />
        </div>
      </div>

      {heroMarket && (
        <FeaturedOutcomeHero
          market={heroMarket}
          effectiveNow={effectiveNow}
          rule={heroRule}
          liveSpot={heroLiveSpot}
          index={safeHeroIdx}
          total={featuredCandidates.length}
          onPrev={() => setHeroIndex((i) => Math.max(0, i - 1))}
          onNext={() => setHeroIndex((i) => Math.min(featuredCandidates.length - 1, i + 1))}
          onOpenMarket={handleOpenMarket}
        />
      )}

      {marketsLoading ? (
        <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2 lg:grid-cols-4">
          {Array.from({ length: 4 }).map((_, i) => (
            <PmAmmOutcomeCardSkeleton key={i} />
          ))}
        </div>
      ) : filteredMarkets.length === 0 ? (
        <EmptyState
          title="No Markets Found"
          description="No prediction markets match the active category or filter."
          action={
            <Button
              variant="secondary"
              size="sm"
              onClick={() => {
                setAssetFilter("ALL");
                setFilterMode("all");
              }}
            >
              Reset Filters
            </Button>
          }
        />
      ) : assetFilter === "ALL" ? (
        <div className="space-y-7">
          <OutcomeCategorySection
            title="Crypto"
            categoryTarget="CRYPTO"
            items={groupedSections.crypto}
            chainNow={chainNow}
            onSelectCategory={setAssetFilter}
            onOpenMarket={handleOpenMarket}
          />
          <OutcomeCategorySection
            title="Stocks"
            categoryTarget="STOCK"
            items={groupedSections.stock}
            chainNow={chainNow}
            onSelectCategory={setAssetFilter}
            onOpenMarket={handleOpenMarket}
          />
          <OutcomeCategorySection
            title="Events"
            categoryTarget="EVENT"
            items={groupedSections.event}
            chainNow={chainNow}
            onSelectCategory={setAssetFilter}
            onOpenMarket={handleOpenMarket}
          />
        </div>
      ) : (
        <div className="space-y-7">
          <OutcomeCategorySection
            title={
              assetFilter === "STOCK"
                ? "Stocks"
                : assetFilter === "EVENT"
                ? "Events"
                : assetFilter === "CRYPTO"
                ? "Crypto"
                : assetFilter
            }
            categoryTarget={assetFilter}
            items={filteredMarkets}
            chainNow={chainNow}
            onSelectCategory={setAssetFilter}
            onOpenMarket={handleOpenMarket}
          />
        </div>
      )}
    </PageContainer>
  );
}
