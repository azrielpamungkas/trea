import { useQuery } from "@tanstack/react-query";
import { PmAmmClient, deriveLpPosition } from "@pm-amm/sdk";
import { Connection, PublicKey } from "@solana/web3.js";
import { PM_AMM_PROGRAM_ID } from "../../config";
import {
  fetchAllLpVaults,
  fetchAllVaultAllocations,
  fetchLpVault,
  fetchVaultDepositor,
} from "../../lib/lpVault";
import type { MarketListItem } from "../../lib/predictive";
import { vaultKeys } from "../../lib/queryKeys";

export function useAllLpVaultsQuery(
  connection: Connection,
  options?: { refetchInterval?: number | false }
) {
  return useQuery({
    queryKey: vaultKeys.list(),
    queryFn: () => fetchAllLpVaults(connection),
    refetchInterval: options?.refetchInterval ?? 30_000,
  });
}

export function useLpVaultQuery(
  connection: Connection,
  vaultId = 0,
  options?: { refetchInterval?: number | false }
) {
  return useQuery({
    queryKey: vaultKeys.state(vaultId),
    queryFn: () => fetchLpVault(connection, vaultId),
    refetchInterval: options?.refetchInterval ?? 30_000,
  });
}

export function useVaultDepositorQuery(
  connection: Connection,
  vault: PublicKey | null,
  owner: PublicKey | null
) {
  const vaultStr = vault?.toBase58() ?? "";
  const ownerStr = owner?.toBase58() ?? "";
  return useQuery({
    queryKey: vaultKeys.depositor(vaultStr, ownerStr),
    enabled: Boolean(vault && owner),
    queryFn: () => (vault && owner ? fetchVaultDepositor(connection, vault, owner) : null),
  });
}

export function useVaultAllocationsQuery(connection: Connection, vault: PublicKey | null) {
  const vaultStr = vault?.toBase58() ?? "";
  return useQuery({
    queryKey: vaultKeys.allocations(vaultStr),
    enabled: Boolean(vault),
    queryFn: () => (vault ? fetchAllVaultAllocations(connection, vault) : []),
  });
}

export function useDirectLpPositionsQuery(
  pmClient: PmAmmClient,
  owner: PublicKey | null,
  markets: MarketListItem[]
) {
  const ownerStr = owner?.toBase58() ?? "";
  return useQuery({
    queryKey: [...vaultKeys.directLp(ownerStr), markets.length],
    enabled: Boolean(owner) && markets.length > 0,
    queryFn: async () => {
      if (!owner) return new Map<string, bigint>();
      const pmProgramId = new PublicKey(PM_AMM_PROGRAM_ID);
      const pdas = markets.map((m) => deriveLpPosition(pmProgramId, m.publicKey, owner));
      const lpNs = pmClient.program.account as unknown as {
        lpPosition: { fetchMultiple(keys: PublicKey[]): Promise<Array<{ shares?: { toString(): string } } | null>> };
      };
      const accounts = await lpNs.lpPosition.fetchMultiple(pdas).catch(() => []);
      const out = new Map<string, bigint>();
      for (let i = 0; i < markets.length; i++) {
        const acc = accounts[i];
        if (acc?.shares) {
          const s = BigInt(acc.shares.toString());
          if (s > 0n) out.set(markets[i].publicKey.toBase58(), s);
        }
      }
      return out;
    },
  });
}
