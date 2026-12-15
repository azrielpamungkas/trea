import React, { Suspense, lazy, useMemo } from "react";
import { Navigate, Route, Routes, useLocation, useNavigate, useParams } from "react-router-dom";
import { AgentWalletInfo, ExecutionMode, OnChainPermitInfo, PaperTrade } from "./types";

const TokenDetailView = lazy(() =>
  import("./pages/trade.page").then((m) => ({ default: m.TokenDetailView }))
);
const OutcomeDetailView = lazy(() =>
  import("./pages/outcome-detail.page").then((m) => ({ default: m.OutcomeDetailView }))
);
const TrySandboxView = lazy(() =>
  import("./pages/outcomes.page").then((m) => ({ default: m.TrySandboxView }))
);
const LeaderboardView = lazy(() =>
  import("./pages/leaderboard.page").then((m) => ({ default: m.LeaderboardView }))
);
const VaultsView = lazy(() =>
  import("./pages/vaults.page").then((m) => ({ default: m.VaultsView }))
);
const VaultDetailView = lazy(() =>
  import("./pages/vault-detail.page").then((m) => ({ default: m.VaultDetailView }))
);
const OracleTrackerView = lazy(() =>
  import("./pages/oracle.page").then((m) => ({ default: m.OracleTrackerView }))
);
const ExploreView = lazy(() =>
  import("./pages/explore.page").then((m) => ({ default: m.ExploreView }))
);
const PortfolioView = lazy(() =>
  import("./pages/portfolio.page").then((m) => ({ default: m.PortfolioView }))
);

export type AppRoute = "trade" | "outcomes" | "vaults" | "oracle" | "explore" | "portfolio" | "leaderboard";

export const ROUTES = {
  trade: "/trade",
  outcomes: "/outcomes",
  vaults: "/vaults",
  oracle: "/oracle",
  explore: "/explore",
  portfolio: "/portfolio",
  leaderboard: "/leaderboard",
} as const;

export interface NavItemConfig {
  route: AppRoute;
  path: string;
  label: string;
  requiresAgentWallet?: boolean;
}

export const NAV_ITEMS: NavItemConfig[] = [
  { route: "trade", path: ROUTES.trade, label: "Trade" },
  { route: "outcomes", path: ROUTES.outcomes, label: "Outcomes" },
  { route: "vaults", path: ROUTES.vaults, label: "Vaults" },
  { route: "oracle", path: ROUTES.oracle, label: "Oracle" },
  { route: "explore", path: ROUTES.explore, label: "Explore" },
  { route: "portfolio", path: ROUTES.portfolio, label: "Portfolio" },
  { route: "leaderboard", path: ROUTES.leaderboard, label: "Leaderboard" },
];

export function useAppRouter() {
  const location = useLocation();
  const rrNavigate = useNavigate();

  const route: AppRoute = useMemo(() => {
    const clean = (location.pathname.replace(/\/+$/, "") || "/").toLowerCase();
    if (clean === "/outcomes" || clean.startsWith("/outcomes/")) return "outcomes";
    if (clean === "/vaults" || clean.startsWith("/vaults/")) return "vaults";
    if (clean === "/oracle") return "oracle";
    if (clean === "/explore") return "explore";
    if (clean === "/portfolio" || clean === "/faucet") return "portfolio";
    if (clean === "/leaderboard") return "leaderboard";
    return "trade";
  }, [location.pathname]);

  return {
    route,
    navigate: (to: string) => rrNavigate(to),
  };
}

interface MainViewportProps {
  route?: AppRoute;
  navigate: (to: string) => void;
  mainWalletAddress: string;
  agentWallet: AgentWalletInfo | null;
  onAgentWalletChange?: (wallet: AgentWalletInfo) => void;
  permitActive: boolean;
  executionMode: ExecutionMode;
  onChangeExecutionMode: (mode: ExecutionMode) => void;
  onChainPermit: OnChainPermitInfo | null;
  paperTrades: PaperTrade[];
  onRefreshWallet: () => void;
  onSendPrompt: (prompt: string) => void;
  onSaveSecuritySettings: (settings: { dailyBudgetUsd: number; slippageBps: number }) => Promise<void>;
  onRevokeSecurity: () => Promise<void>;
  securitySaving: boolean;
}

function TokenDetailRoute({
  mainWalletAddress,
  paperTrades,
  navigate,
  onSendPrompt,
}: {
  mainWalletAddress: string;
  paperTrades: PaperTrade[];
  navigate: (to: string) => void;
  onSendPrompt: (prompt: string) => void;
}) {
  const { symbol } = useParams<{ symbol: string }>();
  return (
    <TokenDetailView
      symbol={(symbol || "SOL").toUpperCase()}
      mainWalletAddress={mainWalletAddress}
      paperTrades={paperTrades}
      onBack={() => navigate(ROUTES.trade)}
      onSelectToken={(sym) => navigate(`${ROUTES.trade}/${sym}`)}
      onSendPrompt={onSendPrompt}
    />
  );
}

function OutcomeDetailRoute({ navigate }: { navigate: (to: string) => void }) {
  const { marketId } = useParams<{ marketId: string }>();
  const location = useLocation();
  const initialSide = (location.state as { side?: "yes" | "no" } | null)?.side || "yes";
  return (
    <OutcomeDetailView
      marketId={marketId || ""}
      initialSide={initialSide}
      onBack={() => navigate(ROUTES.outcomes)}
    />
  );
}

function VaultDetailRoute({ navigate }: { navigate: (to: string) => void }) {
  const { vaultId } = useParams<{ vaultId: string }>();
  const parsed = Number(vaultId);
  return (
    <VaultDetailView
      vaultId={Number.isFinite(parsed) && parsed >= 0 ? parsed : 0}
      onBack={() => navigate(ROUTES.vaults)}
    />
  );
}

export function MainViewport(props: MainViewportProps) {
  return (
    <Suspense
      fallback={
        <div className="flex h-full min-h-[240px] items-center justify-center text-xs text-muted">
          Loading view...
        </div>
      }
    >
      <Routes>
        <Route path="/" element={<Navigate to={ROUTES.trade} replace />} />
        <Route
          path={ROUTES.trade}
          element={
            <TokenDetailRoute
              mainWalletAddress={props.mainWalletAddress}
              paperTrades={props.paperTrades}
              navigate={props.navigate}
              onSendPrompt={props.onSendPrompt}
            />
          }
        />
        <Route
          path={`${ROUTES.trade}/:symbol`}
          element={
            <TokenDetailRoute
              mainWalletAddress={props.mainWalletAddress}
              paperTrades={props.paperTrades}
              navigate={props.navigate}
              onSendPrompt={props.onSendPrompt}
            />
          }
        />
        <Route path={ROUTES.outcomes} element={<TrySandboxView />} />
        <Route path={`${ROUTES.outcomes}/:marketId`} element={<OutcomeDetailRoute navigate={props.navigate} />} />
        <Route path={ROUTES.vaults} element={<VaultsView />} />
        <Route path={`${ROUTES.vaults}/:vaultId`} element={<VaultDetailRoute navigate={props.navigate} />} />
        <Route path={ROUTES.oracle} element={<OracleTrackerView />} />
        <Route path={ROUTES.explore} element={<ExploreView />} />
        <Route path={ROUTES.portfolio} element={<PortfolioView />} />
        <Route path="/faucet" element={<Navigate to={ROUTES.portfolio} replace />} />
        <Route path={ROUTES.leaderboard} element={<LeaderboardView />} />
        <Route path="*" element={<Navigate to={ROUTES.trade} replace />} />
      </Routes>
    </Suspense>
  );
}
