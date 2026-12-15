export interface AgentItem {
  id: string;
  title: string;
  description: string;
  author?: string;
  category: "treasol" | "community";
  theme?: "amber" | "teal" | "blue" | "green" | "purple" | "olive";
  tokens: string[];
  paperBalance: number;
  returnUsd: number;
  returnPercent: number;
  thesis: string;
  strategyParams: {
    venue: string;
    trigger: string;
    action: string;
    leverage: string;
    maxSlippage: string;
    budget: string;
  };
  cronStatus?: "active" | "paused" | "completed" | "failed" | "executing";
  nextRunAt?: string;
  executionCount?: number;
  maxExecutions?: number;
  sparklineData: number[];
}

export interface PromptShortcut {
  id: string;
  iconType: "btc" | "derive" | "paper" | "sports" | "pacifica" | "sol" | "hype";
  label: string;
  prompt: string;
}

export interface PaperTrade {
  id: string;
  timestamp: string;
  type: string;
  pair: string;
  price: number;
  amount: number;
  venue: string;
  pnlUsd: number;
  pnlPercent: number;
}

export interface McpToolCallRecord {
  tool: string;
  category: "read" | "tx" | "strategy";
  args?: Record<string, any>;
  result?: any;
  summary: string;
  timestamp: string;
}

export interface SplBalances {
  dUSDC: number;
  usdc: number;
  usdt?: number;
  dRAY: number;
  usdp?: number;
}

export interface PacificaAccountSummary {
  balance: number;
  accountEquity: number;
  availableToSpend: number;
  availableToWithdraw: number;
  totalMarginUsed: number;
  positionsCount: number;
  ordersCount: number;
}

export interface AgentWalletInfo {
  ownerAddress: string;
  agentAddress: string;
  label?: string;
  shortTag?: string;
  isActive?: boolean;
  isNew?: boolean;
  balance: WalletBalance;
  splBalances?: SplBalances | null;
  pacificaAccount?: PacificaAccountSummary | null;
}

export interface ChatSession {
  id: string;
  title: string;
  messages: ChatMessage[];
  archived: boolean;
  updatedAt: string;
}

export interface StrategyPreview {
  id: string;
  trigger: string;
  exitTrigger?: string;
  action: string;
  venue: string;
  leverage: string;
  slippage: string;
  dailyBudget: string;
  cronStatus?: "active" | "paused" | "completed" | "failed";
  lastError?: string;
  rawStrategy?: any;
}

export type ExecutionMode = "ask" | "auto";

export interface TxRiskWarning {
  code: string;
  severity: "info" | "warning" | "high";
  message: string;
}

export interface TxShieldReport {
  riskLevel: "low" | "medium" | "high";
  warnings: TxRiskWarning[];
  checks?: {
    verifiedMint: boolean;
    knownProgram: boolean;
    slippageOk: boolean;
    priceImpactOk: boolean;
  };
  simulationSummary: {
    simulated: boolean;
    summary: string;
    balanceChanges: string[];
  };
}

export interface VenueQuoteItem {
  venue: string;
  label: string;
  expectedOut: number;
  effectivePrice: number;
  priceImpactPct?: number;
  selected?: boolean;
}

export interface QuoteComparisonResult {
  bestVenue: string;
  priceDeltaPct: number;
  priceImpactPct?: number;
  quotes: VenueQuoteItem[];
  recommendedReason: string;
}

export interface ProvenanceBadgeInfo {
  id: string;
  digest: string;
  onChainStatus: "confirmed" | "hash_only";
  txSignature?: string;
  explorerUrl?: string;
}

export interface PendingTradeAction {
  id: string;
  tool:
    | "execute_spot_trade"
    | "execute_perp_order"
    | "execute_cross_market_hedge"
    | "execute_pm_amm_swap"
    | "transfer_token"
    | "buy_ai_credits"
    | "mint_testnet_usdp"
    | "rebalance_portfolio";
  args: Record<string, any>;
  summary: string;
  inputToken: string;
  outputToken: string;
  amountLabel: string;
  slippageBps: number;
  status?: "pending" | "executing" | "executed" | "cancelled" | "failed";
  explorerUrl?: string;
  error?: string;
  shieldReport?: TxShieldReport;
  quoteComparison?: QuoteComparisonResult;
}

export interface CreditPackage {
  id: string;
  name: string;
  credits: number;
  priceSol: number;
  priceUsd?: number;
}

export interface CreditPurchaseRecord {
  txSignature: string;
  ownerAddress: string;
  packageId: string;
  credits: number;
  amountSol: number;
  paymentAsset?: "SOL" | "USDC" | "dUSDC";
  amountToken?: number;
  paymentSource: "agent_wallet" | "main_wallet";
  payerAddress: string;
  treasuryAddress: string;
  explorerUrl: string;
  createdAt: string;
}

export interface WeeklyTokenUsage {
  tokensUsed: number;
  tokenLimit: number;
  remainingTokens: number;
  lastRequestTokens?: number;
  weekStart: string;
  provider?: string;
  model?: string;
  limitReached: boolean;
}

export interface AiCreditBalance {
  ownerAddress: string;
  credits: number;
  dailyGrantDate: string;
  totalSpent: number;
  treasuryAddress: string;
  packages: CreditPackage[];
  recentPurchases: CreditPurchaseRecord[];
}

export interface AppNotification {
  id: string;
  ownerAddress: string;
  strategyId: string;
  status: "executed" | "failed" | "completed";
  title: string;
  message: string;
  explorerUrl?: string;
  isRead: boolean;
  createdAt: string;
}

export interface CronTickLog {
  timestamp: string;
  strategyId: string;
  strategyTitle: string;
  phase: "entry" | "exit";
  metric: string;
  observedValue: number;
  targetValue: number;
  triggered: boolean;
  status?: "waiting" | "scheduled" | "executing" | "executed" | "failed" | "paused" | "completed";
  actionTaken: string;
  error?: string;
}

export interface TicketPrefill {
  asset: "SOL" | "BTC" | "ETH";
  side: "long" | "short";
  leverage?: number;
  collateralUsdc?: number;
  hedgeAmountMusdc?: number;
  pmMarketPubkey?: string;
}

export type DecisionArtifact =
  | {
      type: "instrument_verdict";
      title: string;
      asset: string;
      spotPriceUsd: number;
      recommended: "perps" | "pm_amm" | "hybrid";
      perps: {
        roiPct: number;
        feePct: number;
        liquidationRisk: string;
        summary: string;
      };
      pmAmm: {
        roiPct: number;
        feePct: number;
        liquidationRisk: string;
        summary: string;
      };
      prefill?: TicketPrefill;
    }
  | {
      type: "hedge_payoff";
      title: string;
      asset: string;
      spotPriceUsd: number;
      leverage: number;
      collateralUsdc: number;
      hedgeStakeMusdc: number;
      scenarios: Array<{
        label: string;
        priceMovePct: number;
        targetPriceUsd: number;
        unhedgedPnlUsd: number;
        hedgedPnlUsd: number;
      }>;
      prefill?: TicketPrefill;
    }
  | {
      type: "edge_finder";
      title: string;
      asset: string;
      spotPriceUsd: number;
      markets: Array<{
        pubkey: string;
        name: string;
        strikeUsd: number | null;
        distancePct: number | null;
        yesOddsPct: number;
        noOddsPct: number;
        payoutMultiplier: number;
        secondsLeft: number;
      }>;
      prefill?: TicketPrefill;
    }
    | {
        type: "catalyst_matrix";
        title: string;
        events: Array<{
          pubkey: string;
          name: string;
          expiryLabel: string;
          yesOddsPct: number;
          noOddsPct: number;
          strategyOption: string;
        }>;
        prefill?: TicketPrefill;
      }
    | {
        type: "backtest_report";
        title: string;
        asset: string;
        poolName: string;
        poolAddress: string;
        poolStatus: "active" | "illiquid" | "dead";
        reserveUsd: number;
        timeframe: string;
        candlesAnalyzed: number;
        totalTrades: number;
        netReturnPct: number;
        netPnlUsd: number;
        maxDrawdownPct: number;
        winRatePct: number;
        feePct: number;
        slippagePct: number;
        equityCurve?: number[];
        survivorshipBiasFree: boolean;
        attribution: string;
        prefill?: TicketPrefill;
      };

export interface ChatMessage {
  id: string;
  sender: "user" | "treasol";
  text: string;
  timestamp: string;
  strategy?: StrategyPreview;
  strategyStatus?: "pending" | "confirmed" | "cancelled";
  pendingActions?: PendingTradeAction[];
  toolCalls?: McpToolCallRecord[];
  provenance?: ProvenanceBadgeInfo;
  artifact?: DecisionArtifact;
}

export interface WalletBalance {
  sol: number;
  usdc: number;
  usdt?: number;
  isLiveRpc?: boolean;
}

export interface OnChainPermitInfo {
  exists: boolean;
  programId: string;
  pdaAddress: string;
  owner?: string;
  agent?: string;
  isActive?: boolean;
  executionMode?: ExecutionMode;
  maxSpendPerTradeUsd?: number;
  maxDailyBudgetUsd?: number;
  spentTodayUsd?: number;
  maxSlippageBps?: number;
  explorerUrl: string;
}

export interface OpenPositionDetail {
  id: string;
  asset: string;
  venue: string;
  side: string;
  sizeUsd: number;
  notionalUsd?: number;
  sizeAsset?: number;
  leverage: number;
  entryPrice: number;
  markPrice?: number;
  unrealizedPnlUsd?: number;
  unrealizedPnlPercent?: number;
  marginUsd?: number;
  fundingUsd?: number;
  liquidationPrice?: number | null;
  openedAt: string;
  isLive?: boolean;
}
