import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { AnchorProvider, Wallet } from "@anchor-lang/core";
import { PmAmmClient } from "@pm-amm/sdk";
import { TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { Connection, Keypair, LAMPORTS_PER_SOL, PublicKey } from "@solana/web3.js";
import { PM_AMM_COLLATERAL_MINT, PM_AMM_PROGRAM_ID } from "../../config";
import { fetchOnChainClockSeconds, type MarketListItem } from "../../lib/predictive";
import { pmAmmKeys } from "../../lib/queryKeys";
import { fetchMarketRulesMap, fetchTreaPmAmmMarkets } from "../../lib/trea-hedge";

export interface UserPmPosition {
  market: MarketListItem;
  yesBalance: number;
  noBalance: number;
}

export interface TradingAccountBalances {
  yesBal: number;
  noBal: number;
  tradingUsdcBal: number | null;
  tradingSolBal: number | null;
}

export function usePmAmmClient(connection: Connection, tradingKeypair: Keypair | null): PmAmmClient {
  const readKp = useMemo(() => tradingKeypair ?? Keypair.generate(), [tradingKeypair]);
  return useMemo(() => {
    const signerWallet = {
      publicKey: readKp.publicKey,
      signTransaction: async <
        T extends { partialSign?: (...args: any[]) => void; sign?: (...args: any[]) => void }
      >(
        tx: T
      ) => {
        if (tradingKeypair) {
          if ("version" in tx && typeof tx.sign === "function") tx.sign([tradingKeypair]);
          else if (typeof tx.partialSign === "function") tx.partialSign(tradingKeypair);
        }
        return tx;
      },
      signAllTransactions: async <
        T extends { partialSign?: (...args: any[]) => void; sign?: (...args: any[]) => void }
      >(
        txs: T[]
      ) => {
        if (tradingKeypair) {
          for (const tx of txs) {
            if ("version" in tx && typeof tx.sign === "function") tx.sign([tradingKeypair]);
            else if (typeof tx.partialSign === "function") tx.partialSign(tradingKeypair);
          }
        }
        return txs;
      },
    } as unknown as Wallet;
    const provider = new AnchorProvider(connection, signerWallet, { commitment: "confirmed" });
    return PmAmmClient.fromProvider(
      provider,
      new PublicKey(PM_AMM_PROGRAM_ID),
      new PublicKey(PM_AMM_COLLATERAL_MINT)
    );
  }, [connection, readKp, tradingKeypair]);
}

export function useChainNowQuery(
  connection: Connection,
  options?: { refetchInterval?: number | false }
) {
  return useQuery({
    queryKey: pmAmmKeys.chainNow(),
    queryFn: () => fetchOnChainClockSeconds(connection),
    refetchInterval: options?.refetchInterval ?? false,
  });
}

export function usePmAmmMarketsQuery(
  client: PmAmmClient,
  options?: { refetchInterval?: number | false }
) {
  return useQuery({
    queryKey: pmAmmKeys.markets(),
    queryFn: () => fetchTreaPmAmmMarkets(client.program.provider.connection, client),
    refetchInterval: options?.refetchInterval ?? false,
  });
}

export function usePmAmmUserPositionsQuery(
  connection: Connection,
  ownerPubkey: PublicKey | null,
  markets: MarketListItem[]
) {
  const ownerStr = ownerPubkey?.toBase58() ?? "";
  return useQuery({
    queryKey: [...pmAmmKeys.positions(ownerStr), markets.length],
    enabled: Boolean(ownerPubkey) && markets.length > 0,
    queryFn: async (): Promise<UserPmPosition[]> => {
      if (!ownerPubkey) return [];
      const tokenAccounts = await connection
        .getParsedTokenAccountsByOwner(ownerPubkey, { programId: TOKEN_PROGRAM_ID })
        .catch(() => ({ value: [] as any[] }));
      const mintBalances = new Map<string, number>();
      for (const acc of tokenAccounts.value) {
        const parsed = acc.account.data?.parsed?.info;
        if (parsed?.mint && parsed?.tokenAmount?.uiAmount) {
          mintBalances.set(parsed.mint, Number(parsed.tokenAmount.uiAmount));
        }
      }
      const positions: UserPmPosition[] = [];
      for (const m of markets) {
        const yesBal = mintBalances.get(m.account.yesMint.toBase58()) || 0;
        const noBal = mintBalances.get(m.account.noMint.toBase58()) || 0;
        if (yesBal > 0.001 || noBal > 0.001) {
          positions.push({ market: m, yesBalance: yesBal, noBalance: noBal });
        }
      }
      return positions;
    },
  });
}

export function usePmAmmMarketDetailQuery(client: PmAmmClient, marketId: string) {
  return useQuery({
    queryKey: pmAmmKeys.marketDetail(marketId),
    enabled: Boolean(marketId),
    queryFn: async (): Promise<MarketListItem | null> => {
      let targetPk: PublicKey;
      try {
        targetPk = new PublicKey(marketId);
      } catch {
        return null;
      }
      const account = await client.fetchMarket(targetPk);
      return account ? { publicKey: targetPk, account } : null;
    },
  });
}

export function usePmAmmMarketRuleQuery(connection: Connection, marketId: string) {
  return useQuery({
    queryKey: pmAmmKeys.marketRule(marketId),
    enabled: Boolean(marketId),
    queryFn: async () => {
      const rulesMap = await fetchMarketRulesMap(connection);
      return rulesMap.get(marketId) ?? null;
    },
  });
}

export function useTradingAccountBalancesQuery(
  connection: Connection,
  tradingKeypair: Keypair | null,
  market: MarketListItem | null
) {
  const ownerStr = tradingKeypair?.publicKey.toBase58() ?? "";
  const marketId = market?.publicKey.toBase58() ?? "";

  return useQuery({
    queryKey: pmAmmKeys.balances(ownerStr, marketId),
    enabled: Boolean(tradingKeypair && market),
    queryFn: async (): Promise<TradingAccountBalances> => {
      if (!tradingKeypair || !market) {
        return { yesBal: 0, noBal: 0, tradingUsdcBal: null, tradingSolBal: null };
      }
      const pubkey = tradingKeypair.publicKey;
      const [tokenAccounts, solLamports] = await Promise.all([
        connection
          .getParsedTokenAccountsByOwner(pubkey, { programId: TOKEN_PROGRAM_ID })
          .catch(() => ({ value: [] as any[] })),
        connection.getBalance(pubkey, "confirmed").catch(() => null),
      ]);
      let yesBal = 0;
      let noBal = 0;
      let tradingUsdcBal = 0;
      const collateralMintStr = market.account.collateralMint.toBase58();
      const yesMintStr = market.account.yesMint.toBase58();
      const noMintStr = market.account.noMint.toBase58();
      for (const acc of tokenAccounts.value) {
        const parsed = acc.account.data?.parsed?.info;
        if (parsed?.mint === yesMintStr) {
          yesBal = Number(parsed.tokenAmount?.uiAmount ?? 0);
        } else if (parsed?.mint === noMintStr) {
          noBal = Number(parsed.tokenAmount?.uiAmount ?? 0);
        } else if (parsed?.mint === collateralMintStr) {
          tradingUsdcBal = Number(parsed.tokenAmount?.uiAmount ?? 0);
        }
      }
      return {
        yesBal,
        noBal,
        tradingUsdcBal,
        tradingSolBal: solLamports !== null ? solLamports / LAMPORTS_PER_SOL : null,
      };
    },
  });
}
