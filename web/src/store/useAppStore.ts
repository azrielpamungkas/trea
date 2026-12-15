import { create } from "zustand";
import {
  AgentItem,
  AgentWalletInfo,
  AiCreditBalance,
  AppNotification,
  CronTickLog,
  ExecutionMode,
  OnChainPermitInfo,
  PaperTrade,
  StrategyPreview,
  TicketPrefill,
  WalletBalance,
  WeeklyTokenUsage,
} from "../types";

export interface AppStoreState {
  connected: boolean;
  walletAddress: string;
  walletAdapterConnected: boolean;
  walletBalance: WalletBalance | null;
  agentWallet: AgentWalletInfo | null;
  permitActive: boolean;
  executionMode: ExecutionMode;
  onChainPermit: OnChainPermitInfo | null;
  creditBalance: AiCreditBalance | null;
  creditLoading: boolean;
  tokenUsage: WeeklyTokenUsage | null;
  tokenUsageLoading: boolean;
  selectedModel: string;
  loadingAgents: boolean;
  treasolAgents: AgentItem[];
  communityAgents: AgentItem[];
  selectedAgent: AgentItem | null;
  preview: StrategyPreview | null;
  paperTrades: PaperTrade[];
  drawerCronLogs: CronTickLog[];
  notifications: AppNotification[];
  unreadCount: number;
  toastNotification: AppNotification | null;
  securitySaving: boolean;
  loading: boolean;
  isRunning: boolean;

  setWalletConnection: (payload: {
    walletAddress: string;
    connected: boolean;
    walletAdapterConnected: boolean;
  }) => void;
  setWalletBalance: (walletBalance: WalletBalance | null) => void;
  setAgentWallet: (agentWallet: AgentWalletInfo | null) => void;
  setPermitActive: (permitActive: boolean) => void;
  setExecutionMode: (executionMode: ExecutionMode) => void;
  setOnChainPermit: (
    updater:
      | OnChainPermitInfo
      | null
      | ((prev: OnChainPermitInfo | null) => OnChainPermitInfo | null)
  ) => void;
  setCreditBalance: (creditBalance: AiCreditBalance | null) => void;
  setCreditLoading: (creditLoading: boolean) => void;
  setTokenUsage: (tokenUsage: WeeklyTokenUsage | null) => void;
  setTokenUsageLoading: (tokenUsageLoading: boolean) => void;
  setSelectedModel: (selectedModel: string) => void;
  setLoadingAgents: (loadingAgents: boolean) => void;
  setTreasolAgents: (
    updater: AgentItem[] | ((prev: AgentItem[]) => AgentItem[])
  ) => void;
  setCommunityAgents: (
    updater: AgentItem[] | ((prev: AgentItem[]) => AgentItem[])
  ) => void;
  setSelectedAgent: (selectedAgent: AgentItem | null) => void;
  setPreview: (preview: StrategyPreview | null) => void;
  setPaperTrades: (
    updater: PaperTrade[] | ((prev: PaperTrade[]) => PaperTrade[])
  ) => void;
  setDrawerCronLogs: (drawerCronLogs: CronTickLog[]) => void;
  setNotifications: (
    updater: AppNotification[] | ((prev: AppNotification[]) => AppNotification[])
  ) => void;
  setUnreadCount: (updater: number | ((prev: number) => number)) => void;
  setToastNotification: (toastNotification: AppNotification | null) => void;
  setSecuritySaving: (securitySaving: boolean) => void;
  setLoading: (loading: boolean) => void;
  setIsRunning: (isRunning: boolean) => void;
  tradeBottomTab: "balances" | "positions" | "orders" | "history" | "outcomes";
  setTradeBottomTab: (tab: "balances" | "positions" | "orders" | "history" | "outcomes") => void;
  sessionVersion: number;
  bumpSessionVersion: () => void;
  establishModalOpen: boolean;
  setEstablishModalOpen: (open: boolean) => void;
  ticketPrefill: (TicketPrefill & { id: string }) | null;
  setTicketPrefill: (prefill: TicketPrefill | null) => void;
}

export const useAppStore = create<AppStoreState>((set) => ({
  connected: false,
  walletAddress: "",
  walletAdapterConnected: false,
  walletBalance: null,
  agentWallet: null,
  permitActive: false,
  executionMode: "ask",
  onChainPermit: null,
  creditBalance: null,
  creditLoading: false,
  tokenUsage: null,
  tokenUsageLoading: false,
  selectedModel: "gpt-oss-120b",
  loadingAgents: true,
  treasolAgents: [],
  communityAgents: [],
  selectedAgent: null,
  preview: null,
  paperTrades: [],
  drawerCronLogs: [],
  notifications: [],
  unreadCount: 0,
  toastNotification: null,
  securitySaving: false,
  loading: false,
  isRunning: false,
  tradeBottomTab: (() => {
    try {
      const saved = typeof window !== "undefined" ? window.localStorage.getItem("trea_trade_bottom_tab") : null;
      if (saved === "balances" || saved === "positions" || saved === "orders" || saved === "history" || saved === "outcomes") {
        return saved;
      }
    } catch {}
    return "positions";
  })(),

  setWalletConnection: (payload) => set(payload),
  setWalletBalance: (walletBalance) => set({ walletBalance }),
  setAgentWallet: (agentWallet) => set({ agentWallet }),
  setPermitActive: (permitActive) => set({ permitActive }),
  setExecutionMode: (executionMode) => set({ executionMode }),
  setOnChainPermit: (updater) =>
    set((state) => ({
      onChainPermit:
        typeof updater === "function" ? updater(state.onChainPermit) : updater,
    })),
  setCreditBalance: (creditBalance) => set({ creditBalance }),
  setCreditLoading: (creditLoading) => set({ creditLoading }),
  setTokenUsage: (tokenUsage) => set({ tokenUsage }),
  setTokenUsageLoading: (tokenUsageLoading) => set({ tokenUsageLoading }),
  setSelectedModel: (selectedModel) => set({ selectedModel }),
  setTradeBottomTab: (tradeBottomTab) => {
    try {
      if (typeof window !== "undefined") {
        window.localStorage.setItem("trea_trade_bottom_tab", tradeBottomTab);
      }
    } catch {}
    set({ tradeBottomTab });
  },
  setLoadingAgents: (loadingAgents) => set({ loadingAgents }),
  setTreasolAgents: (updater) =>
    set((state) => ({
      treasolAgents:
        typeof updater === "function" ? updater(state.treasolAgents) : updater,
    })),
  setCommunityAgents: (updater) =>
    set((state) => ({
      communityAgents:
        typeof updater === "function" ? updater(state.communityAgents) : updater,
    })),
  setSelectedAgent: (selectedAgent) => set({ selectedAgent }),
  setPreview: (preview) => set({ preview }),
  setPaperTrades: (updater) =>
    set((state) => ({
      paperTrades:
        typeof updater === "function" ? updater(state.paperTrades) : updater,
    })),
  setDrawerCronLogs: (drawerCronLogs) => set({ drawerCronLogs }),
  setNotifications: (updater) =>
    set((state) => ({
      notifications:
        typeof updater === "function" ? updater(state.notifications) : updater,
    })),
  setUnreadCount: (updater) =>
    set((state) => ({
      unreadCount:
        typeof updater === "function" ? updater(state.unreadCount) : updater,
    })),
  setToastNotification: (toastNotification) => set({ toastNotification }),
  setSecuritySaving: (securitySaving) => set({ securitySaving }),
  setLoading: (loading) => set({ loading }),
  setIsRunning: (isRunning) => set({ isRunning }),
  sessionVersion: 0,
  bumpSessionVersion: () => set((s) => ({ sessionVersion: s.sessionVersion + 1 })),
  establishModalOpen: false,
  setEstablishModalOpen: (establishModalOpen) => set({ establishModalOpen }),
  ticketPrefill: null,
  setTicketPrefill: (prefill) =>
    set({
      ticketPrefill: prefill ? { ...prefill, id: `${Date.now()}-${Math.random()}` } : null,
    }),
}));
