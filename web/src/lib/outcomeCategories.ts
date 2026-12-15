export type OutcomeCategory = "CRYPTO" | "STOCK" | "EVENT";
export type AssetFilter = "ALL" | "CRYPTO" | "STOCK" | "EVENT" | "SOL" | "BTC" | "ETH";

export const STOCK_TICKER_PATTERNS: Array<{ symbol: string; badge: string; regex: RegExp }> = [
  { symbol: "NVDA", badge: "nvda", regex: /\b(NVDA|NVIDIA|NVDAX)\b/i },
  { symbol: "TSLA", badge: "tsla", regex: /\b(TSLA|TESLA|TSLAX)\b/i },
  { symbol: "AAPL", badge: "aapl", regex: /\b(AAPL|APPLE|AAPLX)\b/i },
  { symbol: "GOOG", badge: "goog", regex: /\b(GOOG|GOOGL|GOOGLE|ALPHABET|GOOGX|GOOGLX)\b/i },
  { symbol: "MSFT", badge: "msft", regex: /\b(MSFT|MICROSOFT|MSFTX)\b/i },
  { symbol: "AMZN", badge: "amzn", regex: /\b(AMZN|AMAZON|AMZNX)\b/i },
  { symbol: "META", badge: "meta", regex: /\b(META|FACEBOOK|METAX)\b/i },
  { symbol: "COIN", badge: "coin", regex: /\b(COIN|COINBASE|COINX)\b/i },
  { symbol: "MSTR", badge: "mstr", regex: /\b(MSTR|MICROSTRATEGY|MSTRX)\b/i },
  { symbol: "SPY", badge: "spy", regex: /\b(SPY|SPX|NASDAQ|QQQ|QQQX|SPYX|XSTOCK)\b/i },
  { symbol: "CRCL", badge: "crcl", regex: /\b(CRCL|CRCLX|CIRCLE)\b/i },
  { symbol: "HOOD", badge: "hood", regex: /\b(HOOD|HOODX|ROBINHOOD)\b/i },
  { symbol: "NFLX", badge: "nflx", regex: /\b(NFLX|NFLXX|NETFLIX)\b/i },
  { symbol: "ORCL", badge: "orcl", regex: /\b(ORCL|ORCLX|ORACLE)\b/i },
  { symbol: "PLTR", badge: "pltr", regex: /\b(PLTR|PLTRX|PALANTIR)\b/i },
  { symbol: "AMD", badge: "amd", regex: /\b(AMD|AMDX)\b/i },
  { symbol: "GLD", badge: "gld", regex: /\b(GLD|GLDX)\b/i },
  { symbol: "LLY", badge: "lly", regex: /\b(LLY|LLYX)\b/i },
  { symbol: "JPM", badge: "jpm", regex: /\b(JPM|JPMX)\b/i },
  { symbol: "BRK", badge: "brk", regex: /\b(BRK|BRKX|BRKB)\b/i },
  { symbol: "STRC", badge: "strc", regex: /\b(STRC|STRCX)\b/i },
  { symbol: "SPCXX", badge: "spcxx", regex: /\b(SPCXX|SPACEX|SPCX)\b/i },
  { symbol: "ANT", badge: "ant", regex: /\b(ANT|ANTX|ANTHROPIC)\b/i },
];

export const CRYPTO_TICKER_PATTERNS: Array<{ symbol: string; badge: string; regex: RegExp }> = [
  { symbol: "BTC", badge: "btc", regex: /\b(BTC|BITCOIN|WBTC)\b/i },
  { symbol: "ETH", badge: "eth", regex: /\b(ETH|ETHEREUM|WETH)\b/i },
  { symbol: "SOL", badge: "sol", regex: /\b(SOL|SOLANA|WSOL)\b/i },
  { symbol: "XRP", badge: "xrp", regex: /\b(XRP|RIPPLE)\b/i },
  { symbol: "BNB", badge: "bnb", regex: /\b(BNB|BINANCE)\b/i },
  { symbol: "DOGE", badge: "doge", regex: /\b(DOGE|DOGECOIN)\b/i },
  { symbol: "ADA", badge: "ada", regex: /\b(ADA|CARDANO)\b/i },
  { symbol: "TRX", badge: "trx", regex: /\b(TRX|TRON)\b/i },
  { symbol: "AVAX", badge: "avax", regex: /\b(AVAX|AVALANCHE)\b/i },
  { symbol: "LINK", badge: "link", regex: /\b(LINK|CHAINLINK)\b/i },
  { symbol: "SUI", badge: "sui", regex: /\b(SUI)\b/i },
  { symbol: "TON", badge: "ton", regex: /\b(TON|TONCOIN)\b/i },
  { symbol: "DOT", badge: "dot", regex: /\b(DOT|POLKADOT)\b/i },
  { symbol: "LTC", badge: "ltc", regex: /\b(LTC|LITECOIN)\b/i },
  { symbol: "BCH", badge: "bch", regex: /\b(BCH)\b/i },
  { symbol: "XLM", badge: "xlm", regex: /\b(XLM|STELLAR)\b/i },
  { symbol: "HBAR", badge: "hbar", regex: /\b(HBAR|HEDERA)\b/i },
  { symbol: "HYPE", badge: "hype", regex: /\b(HYPE|HYPERLIQUID)\b/i },
  { symbol: "UNI", badge: "uni", regex: /\b(UNI|UNISWAP)\b/i },
  { symbol: "SHIB", badge: "shib", regex: /\b(SHIB|SHIBA)\b/i },
  { symbol: "ZEC", badge: "zec", regex: /\b(ZEC|ZCASH)\b/i },
  { symbol: "LEO", badge: "leo", regex: /\b(LEO|UNUS)\b/i },
];

export const EVENT_KEYWORD_REGEX = /\b(Rank|Dominance|Trending|MCap|Volume)\b/i;

export function classifyOutcomeMarket(title: string): OutcomeCategory {
  if (EVENT_KEYWORD_REGEX.test(title)) {
    return "EVENT";
  }
  if (STOCK_TICKER_PATTERNS.some((p) => p.regex.test(title))) {
    return "STOCK";
  }
  if (CRYPTO_TICKER_PATTERNS.some((p) => p.regex.test(title))) {
    return "CRYPTO";
  }
  return "EVENT";
}

export function matchesAssetFilter(title: string, filter: AssetFilter): boolean {
  if (filter === "ALL") return true;
  const category = classifyOutcomeMarket(title);
  if (filter === "CRYPTO" || filter === "STOCK" || filter === "EVENT") {
    return category === filter;
  }
  const cryptoMatch = CRYPTO_TICKER_PATTERNS.find((p) => p.symbol === filter);
  return cryptoMatch ? cryptoMatch.regex.test(title) : title.toUpperCase().includes(filter);
}

export function inferBadgeSymbol(title: string): string {
  for (const stock of STOCK_TICKER_PATTERNS) {
    if (stock.regex.test(title)) return stock.badge;
  }
  for (const crypto of CRYPTO_TICKER_PATTERNS) {
    if (crypto.regex.test(title)) return crypto.badge;
  }
  return "event";
}
