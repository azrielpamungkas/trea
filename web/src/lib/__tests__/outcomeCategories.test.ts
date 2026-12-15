import { describe, expect, it } from "vitest";
import { classifyOutcomeMarket, inferBadgeSymbol, matchesAssetFilter } from "../outcomeCategories";

describe("Outcome market categories (Crypto, Stock, Event)", () => {
  it("classifies Crypto, Stock, and Event titles without misclassifying stocks as events", () => {
    expect(classifyOutcomeMarket("SOL >= $150 (24H)")).toBe("CRYPTO");
    expect(classifyOutcomeMarket("BTC < $90,000 (7D)")).toBe("CRYPTO");
    expect(classifyOutcomeMarket("ETH >= $3,500 (1H)")).toBe("CRYPTO");

    expect(classifyOutcomeMarket("NVDA >= $125 (24H)")).toBe("STOCK");
    expect(classifyOutcomeMarket("TSLA < $340 (7D)")).toBe("STOCK");
    expect(classifyOutcomeMarket("AAPL xStock >= $345")).toBe("STOCK");
    expect(classifyOutcomeMarket("Tesla Q4 deliveries beat?")).toBe("STOCK");

    expect(classifyOutcomeMarket("Fed cuts target range >= 25bps?")).toBe("EVENT");
    expect(classifyOutcomeMarket("Agave v2.2 mainnet release live?")).toBe("EVENT");
    // Word-boundary check: "Resolution" contains "SOL" substring but must stay EVENT
    expect(classifyOutcomeMarket("Governance resolution passes quorum?")).toBe("EVENT");
    // CoinGecko event-based markets must classify as EVENT even when mentioning SOL/BTC/ETH/HYPE/DOGE
    expect(classifyOutcomeMarket("SOL stays in CoinGecko Top 5 Rank?")).toBe("EVENT");
    expect(classifyOutcomeMarket("BTC Dominance >= 55% at expiry?")).toBe("EVENT");
    expect(classifyOutcomeMarket("Global Crypto MCap >= $3.0T?")).toBe("EVENT");
    expect(classifyOutcomeMarket("HYPE in CoinGecko Top 7 Trending?")).toBe("EVENT");
    expect(classifyOutcomeMarket("SOL 24h Volume >= $2.0B?")).toBe("EVENT");
  });

  it("filters accurately across ALL, CRYPTO, STOCK, EVENT, and specific crypto tickers", () => {
    const titles = [
      "SOL 5m >= $150 (12:00 UTC)",
      "BTC >= $95,000 (24H)",
      "NVDA >= $125 (24H)",
      "TSLA >= $345 (24H)",
      "Fed cuts target range >= 25bps?",
    ];

    expect(titles.filter((t) => matchesAssetFilter(t, "ALL"))).toHaveLength(5);
    expect(titles.filter((t) => matchesAssetFilter(t, "CRYPTO"))).toEqual([
      "SOL 5m >= $150 (12:00 UTC)",
      "BTC >= $95,000 (24H)",
    ]);
    expect(titles.filter((t) => matchesAssetFilter(t, "STOCK"))).toEqual([
      "NVDA >= $125 (24H)",
      "TSLA >= $345 (24H)",
    ]);
    expect(titles.filter((t) => matchesAssetFilter(t, "EVENT"))).toEqual([
      "Fed cuts target range >= 25bps?",
    ]);
    expect(titles.filter((t) => matchesAssetFilter(t, "SOL"))).toEqual([
      "SOL 5m >= $150 (12:00 UTC)",
    ]);
  });

  it("infers stock, crypto, and event badges cleanly", () => {
    expect(inferBadgeSymbol("NVDA >= $125 (24H)")).toBe("nvda");
    expect(inferBadgeSymbol("TSLA >= $345 (24H)")).toBe("tsla");
    expect(inferBadgeSymbol("AAPL >= $340 (24H)")).toBe("aapl");
    expect(inferBadgeSymbol("BTC >= $95,000 (24H)")).toBe("btc");
    expect(inferBadgeSymbol("ETH >= $3,400 (24H)")).toBe("eth");
    expect(inferBadgeSymbol("SOL >= $150 (24H)")).toBe("sol");
    expect(inferBadgeSymbol("Fed cuts target range >= 25bps?")).toBe("event");
  });
});
