import { Connection, Keypair, LAMPORTS_PER_SOL, PublicKey } from "@solana/web3.js";
import { confirmSignature } from "./confirmTx";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import { getActiveRpcPreset, PM_AMM_COLLATERAL_MINT, RPC_PRESETS, SOLANA_RPC_URL, SPL_MINTS, SURFPOOL_PRESET_IDS, getExplorerAddressUrl } from "../config";
import type { AgentWalletInfo, OnChainPermitInfo, WalletBalance } from "../types";
import {
  deleteEncryptedSession,
  isSessionExpired,
  loadEncryptedSession,
  saveEncryptedSession,
  SESSION_TTL_MS,
  touchEncryptedSession,
  type PersistedSessionMeta,
} from "./sessionVault";

const LEGACY_STORAGE_PREFIX = "treasol-trading-account:";
const PUBKEY_STORAGE_PREFIX = "treasol-trading-pubkey:";
const SESSION_CHANNEL_NAME = "trea-trading-session";
const inMemoryTradingKeypairs = new Map<string, Keypair>();
const inMemorySessionMeta = new Map<string, PersistedSessionMeta>();

export type SessionBroadcastEvent =
  | { type: "SESSION_UNLOCKED"; ownerAddress: string }
  | { type: "SESSION_LOCKED"; ownerAddress?: string };

function getSessionBroadcastChannel(): BroadcastChannel | null {
  if (typeof window === "undefined" || typeof window.BroadcastChannel === "undefined") {
    return null;
  }
  return new BroadcastChannel(SESSION_CHANNEL_NAME);
}

function postSessionBroadcast(event: SessionBroadcastEvent): void {
  const ch = getSessionBroadcastChannel();
  if (!ch) return;
  try {
    ch.postMessage(event);
  } finally {
    ch.close();
  }
}

export function getSessionDomain(): string {
  if (typeof window !== "undefined" && window.location?.host) {
    return window.location.host;
  }
  return "localhost";
}

export function clearLegacyTradingStorage(): void {
  if (typeof window === "undefined" || !window.localStorage) return;
  try {
    const keysToDelete: string[] = [];
    for (let i = 0; i < window.localStorage.length; i++) {
      const k = window.localStorage.key(i);
      if (k && k.startsWith(LEGACY_STORAGE_PREFIX)) {
        keysToDelete.push(k);
      }
    }
    for (const k of keysToDelete) {
      window.localStorage.removeItem(k);
    }
  } catch {
    // Ignore storage access errors
  }
}

clearLegacyTradingStorage();

export function buildTradingSessionMessage(
  ownerAddress: string,
  domain = getSessionDomain()
): string {
  return `Trea Non-Custodial Trading Session v2\nDomain: ${domain}\nOwner: ${ownerAddress}`;
}

export async function deriveTradingKeypairFromSignature(
  ownerAddress: string,
  signatureBytes: Uint8Array,
  domain = getSessionDomain()
): Promise<Keypair> {
  const normalized = new Uint8Array(signatureBytes);
  const digest = await crypto.subtle.digest("SHA-256", normalized);
  const seed = new Uint8Array(digest);
  const kp = Keypair.fromSeed(seed);
  const now = Date.now();
  inMemoryTradingKeypairs.set(ownerAddress, kp);
  inMemorySessionMeta.set(ownerAddress, {
    ownerAddress,
    domain,
    createdAt: now,
    expiresAt: now + SESSION_TTL_MS,
    lastActiveAt: now,
  });
  if (typeof window !== "undefined" && window.localStorage) {
    try {
      window.localStorage.setItem(`${PUBKEY_STORAGE_PREFIX}${ownerAddress}`, kp.publicKey.toBase58());
    } catch {
      // Ignore storage errors
    }
  }
  await saveEncryptedSession(ownerAddress, seed, domain, now);
  postSessionBroadcast({ type: "SESSION_UNLOCKED", ownerAddress });
  return kp;
}

export function getKnownTradingAddress(ownerAddress: string): string | null {
  if (!ownerAddress) return null;
  const mem = inMemoryTradingKeypairs.get(ownerAddress);
  if (mem) return mem.publicKey.toBase58();
  if (typeof window !== "undefined" && window.localStorage) {
    try {
      return window.localStorage.getItem(`${PUBKEY_STORAGE_PREFIX}${ownerAddress}`);
    } catch {
      return null;
    }
  }
  return null;
}

export function getTradingKeypair(ownerAddress: string): Keypair | null {
  if (!ownerAddress) return null;
  const kp = inMemoryTradingKeypairs.get(ownerAddress);
  if (!kp) return null;
  const meta = inMemorySessionMeta.get(ownerAddress);
  if (meta && isSessionExpired(meta)) {
    void lockTradingSession(ownerAddress, true);
    return null;
  }
  return kp;
}

export function getTradingSessionMeta(ownerAddress: string): PersistedSessionMeta | null {
  if (!ownerAddress) return null;
  return inMemorySessionMeta.get(ownerAddress) ?? null;
}

export function touchTradingSession(ownerAddress: string): void {
  if (!ownerAddress) return;
  const meta = inMemorySessionMeta.get(ownerAddress);
  if (!meta) return;
  const now = Date.now();
  if (isSessionExpired(meta, now)) {
    void lockTradingSession(ownerAddress, true);
    return;
  }
  inMemorySessionMeta.set(ownerAddress, { ...meta, lastActiveAt: now });
  void touchEncryptedSession(ownerAddress, now);
}

export function clearTradingKeypair(ownerAddress?: string): void {
  if (ownerAddress) {
    const existing = inMemoryTradingKeypairs.get(ownerAddress);
    existing?.secretKey.fill(0);
    inMemoryTradingKeypairs.delete(ownerAddress);
    inMemorySessionMeta.delete(ownerAddress);
  } else {
    for (const kp of inMemoryTradingKeypairs.values()) {
      kp.secretKey.fill(0);
    }
    inMemoryTradingKeypairs.clear();
    inMemorySessionMeta.clear();
  }
}

export async function lockTradingSession(
  ownerAddress?: string,
  broadcast = true
): Promise<void> {
  clearTradingKeypair(ownerAddress);
  await deleteEncryptedSession(ownerAddress);
  if (broadcast) {
    postSessionBroadcast({ type: "SESSION_LOCKED", ownerAddress });
  }
}

export async function restoreTradingSession(ownerAddress: string): Promise<Keypair | null> {
  if (!ownerAddress || ownerAddress === "anon") return null;
  const existing = getTradingKeypair(ownerAddress);
  if (existing) return existing;

  const payload = await loadEncryptedSession(ownerAddress, getSessionDomain());
  if (!payload) return null;

  const kp = Keypair.fromSeed(payload.seed);
  payload.seed.fill(0);
  inMemoryTradingKeypairs.set(ownerAddress, kp);
  inMemorySessionMeta.set(ownerAddress, {
    ownerAddress: payload.ownerAddress,
    domain: payload.domain,
    createdAt: payload.createdAt,
    expiresAt: payload.expiresAt,
    lastActiveAt: payload.lastActiveAt,
  });
  if (typeof window !== "undefined" && window.localStorage) {
    try {
      window.localStorage.setItem(`${PUBKEY_STORAGE_PREFIX}${ownerAddress}`, kp.publicKey.toBase58());
    } catch {
      // Ignore storage errors
    }
  }
  return kp;
}

export function subscribeTradingSessionBroadcast(
  onEvent: (event: SessionBroadcastEvent) => void
): () => void {
  const ch = getSessionBroadcastChannel();
  if (!ch) return () => {};
  const handler = (ev: MessageEvent<SessionBroadcastEvent>) => {
    if (!ev.data || typeof ev.data !== "object") return;
    onEvent(ev.data);
  };
  ch.addEventListener("message", handler);
  return () => {
    ch.removeEventListener("message", handler);
    ch.close();
  };
}

export async function ensureTradingKeypair(
  ownerAddress: string,
  signMessage?: ((msg: Uint8Array) => Promise<Uint8Array>) | null
): Promise<Keypair> {
  const existing = getTradingKeypair(ownerAddress);
  if (existing) {
    touchTradingSession(ownerAddress);
    return existing;
  }
  const restored = await restoreTradingSession(ownerAddress);
  if (restored) return restored;
  if (!ownerAddress || ownerAddress === "anon" || !signMessage) {
    throw new Error("Trading session locked. Click 'Establish Connection' to sign once and unlock.");
  }
  const msg = buildTradingSessionMessage(ownerAddress);
  const sig = await signMessage(new TextEncoder().encode(msg));
  return deriveTradingKeypairFromSignature(ownerAddress, sig);
}

export async function fetchOnChainWalletBalances(
  connection: Connection,
  address: string
): Promise<WalletBalance> {
  const pubkey = new PublicKey(address);

  const fetchSplBalance = async (mintAddress: string): Promise<number> => {
    const mint = new PublicKey(mintAddress);
    try {
      const ata = getAssociatedTokenAddressSync(mint, pubkey);
      const tokBal = await connection.getTokenAccountBalance(ata, "confirmed");
      const ui = Number(tokBal.value.uiAmount ?? 0);
      if (ui > 0) return ui;
    } catch {
      // Fall through to scanning all token accounts for this mint
    }
    try {
      const parsed = await connection.getParsedTokenAccountsByOwner(pubkey, { mint }, "confirmed");
      let total = 0;
      for (const acc of parsed.value) {
        const info = (acc.account.data as { parsed?: { info?: { tokenAmount?: { uiAmount?: number } } } })?.parsed?.info;
        total += Number(info?.tokenAmount?.uiAmount ?? 0);
      }
      return total;
    } catch {
      return 0;
    }
  };

  const [sol, usdc, usdt] = await Promise.all([
    connection
      .getBalance(pubkey, "confirmed")
      .then((lamports) => lamports / LAMPORTS_PER_SOL)
      .catch(() => 0),
    fetchSplBalance(PM_AMM_COLLATERAL_MINT),
    fetchSplBalance(SPL_MINTS.USDT),
  ]);

  return { sol, usdc, usdt, isLiveRpc: true };
}

export async function buildOnChainTradingAccount(
  connection: Connection,
  ownerAddress: string
): Promise<AgentWalletInfo | null> {
  const kp = getTradingKeypair(ownerAddress);
  const agentAddress = kp?.publicKey.toBase58() ?? getKnownTradingAddress(ownerAddress);
  if (!agentAddress) return null;
  const bal = await fetchOnChainWalletBalances(connection, agentAddress);

  return {
    ownerAddress,
    agentAddress,
    label: "Trading Account",
    shortTag: `${agentAddress.slice(0, 4)}..${agentAddress.slice(-4)}`,
    isActive: Boolean(kp),
    isNew: false,
    balance: bal,
    splBalances: {
      usdc: bal.usdc,
      usdt: bal.usdt ?? 0,
      dUSDC: 0,
      dRAY: 0,
      usdp: 0,
    },
    pacificaAccount: null,
  };
}

export async function airdropSol(
  connection: Connection,
  address: string,
  solAmount = 1
): Promise<string> {
  const pubkey = new PublicKey(address);
  const sig = await connection.requestAirdrop(pubkey, Math.round(solAmount * LAMPORTS_PER_SOL));
  await confirmSignature(connection, sig, "confirmed");
  return sig;
}

export function isSurfpoolRpc(rpcUrl?: string): boolean {
  if (!rpcUrl) {
    const active = getActiveRpcPreset();
    if (SURFPOOL_PRESET_IDS.has(active.id)) return true;
    rpcUrl = active.rpcUrl;
  }
  const normalized = rpcUrl.replace(/\/+$/, "");
  const matchedPreset = RPC_PRESETS.find((preset) => preset.rpcUrl.replace(/\/+$/, "") === normalized);
  if (matchedPreset) {
    return SURFPOOL_PRESET_IDS.has(matchedPreset.id);
  }
  return (
    normalized.includes("127.0.0.1") ||
    normalized.includes("localhost") ||
    normalized.includes("surfpool")
  );
}

export async function surfpoolSetTokenAccount(
  ownerAddress: string,
  mintAddress: string,
  uiAmount: number,
  decimals = 6,
  rpcUrl = SOLANA_RPC_URL
): Promise<void> {
  const rawAmount = Math.max(0, Math.round(uiAmount * Math.pow(10, decimals)));
  const res = await fetch(rpcUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "surfnet_setTokenAccount",
      params: [ownerAddress, mintAddress, { amount: rawAmount, state: "initialized" }],
    }),
  });
  const json = (await res.json().catch(() => ({}))) as { error?: unknown };
  if (!res.ok || json.error) {
    throw new Error(`surfnet_setTokenAccount failed: ${JSON.stringify(json.error || res.status)}`);
  }
}

export async function fundTradingAccountViaSurfpool(
  connection: Connection,
  tradingPubkey: PublicKey,
  amount: number,
  asset: "SOL" | "USDT" | "USDC"
): Promise<string> {
  if (asset === "SOL") {
    return airdropSol(connection, tradingPubkey.toBase58(), amount);
  }
  const mint = asset === "USDT" ? SPL_MINTS.USDT : PM_AMM_COLLATERAL_MINT;
  const ata = getAssociatedTokenAddressSync(new PublicKey(mint), tradingPubkey);
  const currentBal = await connection.getTokenAccountBalance(ata, "confirmed").catch(() => null);
  const currentUi = Number(currentBal?.value?.uiAmount ?? 0);
  await surfpoolSetTokenAccount(tradingPubkey.toBase58(), mint, currentUi + amount, 6);
  return `surfpool-${asset.toLowerCase()}-${Date.now()}`;
}

export async function fetchOnChainPermit(
  _connection: Connection,
  ownerAddress: string
): Promise<OnChainPermitInfo | null> {
  return {
    exists: false,
    programId: "",
    pdaAddress: ownerAddress,
    owner: ownerAddress,
    isActive: false,
    explorerUrl: getExplorerAddressUrl(ownerAddress),
  };
}
