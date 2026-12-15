export const API_BASE = (import.meta.env?.VITE_API_BASE_URL || "").replace(/\/+$/, "");

// Deployed program ids. Each one must be executable on the cluster the RPC preset
// points at, otherwise the runtime rejects the tx with InvalidProgramForExecution
// ("This program may not be used for executing instructions") and returns no logs.

// pm-AMM curve. Found on mainnet and devnet.
export const PM_AMM_PROGRAM_ID = "GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y";
export const MAINNET_USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
export const TREA_TEST_USDC_MINT = "o1Ex4JVH4pbZiBH9V54xsG9qGV3XxyHp4wGHWfKsVJU";
export const CIRCLE_DEVNET_USDC_MINT = "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU";
export const DEVNET_USDC_MINT = TREA_TEST_USDC_MINT;
// trea_hedge (market rules, hedge policies, zkTLS resolver).
export const PERP_PM_RESOLVER_PROGRAM_ID = "2b8BkDPHHQeZTuHtJagp39ktmmHroqip552jw3orpCwa";
export const TREA_ORACLE_PROGRAM_ID = "Ay3dzGuWrKMKGU5BybtjjhzcsMeXKR7fVfejJVSwRZxL";
export const TREA_POOLS_PROGRAM_ID = "Dusb4dQBTLYx1X2KTv4FTvTodUwE1X9WgqgmZ4Gsm5Es";
export const TREA_PERPS_PROGRAM_ID = "8pwJL9UHpUfa1cyULUYqdHodkjnhR69bTVrkp5h7LHRW";
export const RECLAIM_ORG_ID = "1c327249-574c-43f6-ba52-b60045c18957";
export const RECLAIM_WITNESS_ADDRESS = "0x244897572368eadf65bfbc5aec98d8e5443a9072";

export interface RpcPreset {
  id: string;
  label: string;
  rpcUrl: string;
  wsUrl: string;
}

export function buildHeliusRpcUrls(
  host = "devnet.helius-rpc.com",
  apiKey?: string
): { rpcUrl: string; wsUrl: string } {
  const cleanHost = host
    .trim()
    .replace(/^https?:\/\//i, "")
    .replace(/^wss?:\/\//i, "")
    .replace(/\/+$/, "");
  const key = apiKey?.trim();
  const suffix = key ? `/?api-key=${key}` : "/";
  return {
    rpcUrl: `https://${cleanHost}${suffix}`,
    wsUrl: `wss://${cleanHost}${suffix}`,
  };
}

const NODE_HELIUS =
  typeof process !== "undefined" && process.env?.HELIUS_API_KEY
    ? buildHeliusRpcUrls(process.env.HELIUS_URL || "devnet.helius-rpc.com", process.env.HELIUS_API_KEY)
    : {
        rpcUrl: "https://api.devnet.solana.com",
        wsUrl: "wss://api.devnet.solana.com",
      };

const DEVNET_BROWSER_RPC =
  typeof window !== "undefined" && window.location?.origin
    ? `${window.location.origin}/api/devnet-rpc`
    : NODE_HELIUS.rpcUrl;

const DEVNET_BROWSER_WS =
  typeof window !== "undefined" && window.location?.host
    ? `${window.location.protocol === "https:" ? "wss:" : "ws:"}//${window.location.host}/api/devnet-rpc`
    : NODE_HELIUS.wsUrl;

export const RPC_PRESETS: RpcPreset[] = [
  {
    id: "devnet",
    label: "Solana Devnet (Helius)",
    rpcUrl: DEVNET_BROWSER_RPC,
    wsUrl: DEVNET_BROWSER_WS,
  },
];

export const SURFPOOL_PRESET_IDS = new Set(["localnet", "trea-demo"]);

const RPC_STORAGE_KEY = "trea_active_rpc_preset";

export function getActiveRpcPreset(): RpcPreset {
  if (typeof window !== "undefined") {
    const saved = window.localStorage.getItem(RPC_STORAGE_KEY);
    const match = RPC_PRESETS.find((p) => p.id === saved);
    if (match) return match;
  }
  if (import.meta.env?.VITE_SOLANA_RPC_URL) {
    const envUrl = import.meta.env.VITE_SOLANA_RPC_URL;
    // When the env value is one of the presets, return the preset so the RPC
    // switcher still has a matching option instead of an unmapped "env" id.
    const samePreset = RPC_PRESETS.find((p) => p.rpcUrl === envUrl);
    if (samePreset) return samePreset;
    return {
      id: "env",
      label: "Surfpool RPC",
      rpcUrl: envUrl,
      wsUrl:
        import.meta.env?.VITE_SOLANA_WS_URL ||
        envUrl.replace(/^http/, "ws").replace(/:8899(\/|$)/, ":8900$1"),
    };
  }
  return RPC_PRESETS[0];
}

export function setActiveRpcPreset(id: string): void {
  if (typeof window !== "undefined") {
    window.localStorage.setItem(RPC_STORAGE_KEY, id);
  }
}

const activeRpc = getActiveRpcPreset();
export const SOLANA_RPC_URL = activeRpc.rpcUrl;
export const SOLANA_WS_URL = activeRpc.wsUrl;
const isMainnetRpc = activeRpc.rpcUrl.includes("mainnet");
export const NETWORK = isMainnetRpc ? "mainnet-beta" : "devnet";
export const PM_AMM_COLLATERAL_MINT = isMainnetRpc
  ? MAINNET_USDC_MINT
  : DEVNET_USDC_MINT;

export function getExplorerClusterQuery(rpcUrl = SOLANA_RPC_URL): string {
  if (rpcUrl.includes("mainnet-beta.solana.com")) {
    return "?cluster=mainnet-beta";
  }
  if (rpcUrl.includes("devnet")) {
    return "?cluster=devnet";
  }
  return `?cluster=custom&customUrl=${encodeURIComponent(rpcUrl)}`;
}

export function getExplorerTxUrl(signature: string, rpcUrl = SOLANA_RPC_URL): string {
  return `https://explorer.solana.com/tx/${signature}${getExplorerClusterQuery(rpcUrl)}`;
}

export function getExplorerAddressUrl(address: string, rpcUrl = SOLANA_RPC_URL): string {
  return `https://explorer.solana.com/address/${address}${getExplorerClusterQuery(rpcUrl)}`;
}

export const SOLANA_EXPLORER_URL = getExplorerAddressUrl(PERP_PM_RESOLVER_PROGRAM_ID);

export const SPL_MINTS = {
  USDC: PM_AMM_COLLATERAL_MINT,
  USDT: "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB",
  dUSDC: "USDCoctVLVnvTXBEuP9s8hntucdJokbo17RwHuNXemT",
  dRAY: "DRay3aNHKdjZ4P4DoRnyxdKh6jBrf4HpjfDkQF7MFPpR",
  USDP: "USDPqRbLidFGufty2s3oizmDEKdqx7ePTqzDMbf5ZKM",
} as const;
