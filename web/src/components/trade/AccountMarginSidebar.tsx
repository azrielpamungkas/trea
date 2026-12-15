import React, { useEffect, useState } from "react";
import { useConnection, useWallet } from "@solana/wallet-adapter-react";
import { LAMPORTS_PER_SOL, PublicKey, SystemProgram, Transaction } from "@solana/web3.js";
import {
  createAssociatedTokenAccountIdempotentInstruction,
  createTransferInstruction,
  getAssociatedTokenAddressSync,
} from "@solana/spl-token";
import { ActionButton, Button } from "../ui";
import { useAppStore } from "../../store/useAppStore";
import { useToastStore } from "../../store/useToastStore";
import { SPL_MINTS, PM_AMM_COLLATERAL_MINT, SOLANA_RPC_URL, getExplorerAddressUrl, getExplorerTxUrl } from "../../config";
import {
  airdropSol,
  buildOnChainTradingAccount,
  fundTradingAccountViaSurfpool,
  getTradingKeypair,
  isSurfpoolRpc,
  touchTradingSession,
} from "../../lib/tradingAccount";
import { useTradingSessionGate } from "../../hooks/useTradingSessionGate";
import { parseSolanaTxError } from "../../lib/solanaErrors";
import { confirmSignature } from "../../lib/confirmTx";
import { UnifiedAccountSummary } from "./UnifiedAccountSummary";
import { DepositModal, type DepositAsset } from "./DepositModal";
import { WithdrawModal } from "./WithdrawModal";
import {
  type ActivePerpItem,
} from "../../lib/trea-perps";

interface AccountMarginSidebarProps {
  effectiveAddress: string;
  filledPositions?: ActivePerpItem[];
  markPrices?: Record<string, number>;
}

export function AccountMarginSidebar({
  effectiveAddress,
  filledPositions = [],
  markPrices = {},
}: AccountMarginSidebarProps) {
  const { connection } = useConnection();
  const { publicKey, sendTransaction, signMessage } = useWallet();
  const { walletBalance: _walletBalance, agentWallet, setAgentWallet, bumpSessionVersion } = useAppStore();
  const showToast = useToastStore((s) => s.showToast);
  const [depositInfoOpen, setDepositInfoOpen] = useState(false);
  const [withdrawOpen, setWithdrawOpen] = useState(false);
  const [airdropping, setAirdropping] = useState(false);
  const [vaultBusy, setVaultBusy] = useState(false);
  const [vaultAmountSol, setVaultAmountSol] = useState("0.1");
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  const availableSol = agentWallet?.balance?.sol ?? 0;
  const availableUsdc = agentWallet?.splBalances?.usdc ?? 0;
  const targetAddress = agentWallet?.agentAddress || effectiveAddress;

  useEffect(() => {
    if ((!withdrawOpen && !depositInfoOpen) || !effectiveAddress) return;
    let active = true;
    buildOnChainTradingAccount(connection, effectiveAddress)
      .then((updated) => {
        if (active && updated) setAgentWallet(updated);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [withdrawOpen, depositInfoOpen, connection, effectiveAddress]);

  const handleAirdropSol = async () => {
    if (!effectiveAddress || airdropping) return;
    setAirdropping(true);
    setStatusMsg(null);
    try {
      const kp = getTradingKeypair(effectiveAddress);
      if (!kp) {
        throw new Error("Trading session locked. Click 'Establish Connection' first.");
      }
      touchTradingSession(effectiveAddress);
      const sig = await airdropSol(connection, kp.publicKey.toBase58(), 1);
      const updated = await buildOnChainTradingAccount(connection, effectiveAddress);
      setAgentWallet(updated);
      const msg = "Airdropped 1 SOL to Trading Account.";
      setStatusMsg(msg);
      showToast({
        variant: "success",
        title: "Airdrop Confirmed",
        message: msg,
        explorerUrl: getExplorerTxUrl(sig),
      });
    } catch (err: any) {
      const msg = parseSolanaTxError(err);
      setStatusMsg(msg);
      showToast({ variant: "error", title: "Airdrop Failed", message: msg });
    } finally {
      setAirdropping(false);
    }
  };

  const handleVaultAction = async (
    kind: "deposit" | "withdraw",
    overrideAmount?: number,
    asset: DepositAsset = "SOL"
  ) => {
    const ownerKey = effectiveAddress || "anon";
    if (vaultBusy) return;
    const amt = overrideAmount ?? Number(vaultAmountSol);
    if (!Number.isFinite(amt) || amt <= 0) {
      const msg = "Enter a valid deposit amount.";
      setStatusMsg(msg);
      showToast({ variant: "error", title: "Invalid Amount", message: msg });
      throw new Error(msg);
    }
    setVaultBusy(true);
    setStatusMsg(null);
    const surfpool = isSurfpoolRpc(SOLANA_RPC_URL);
    try {
      const kp = getTradingKeypair(ownerKey);
      if (!kp) {
        throw new Error("Trading session locked. Click 'Establish Connection' first.");
      }
      touchTradingSession(ownerKey);
      let sig = "";

      if (kind === "deposit" && surfpool) {
        sig = await fundTradingAccountViaSurfpool(connection, kp.publicKey, amt, asset);
      } else if (kind === "deposit" && asset === "USDC") {
        if (!publicKey || !sendTransaction) {
          throw new Error("Connect your main Solana wallet to transfer USDC to Trading Account.");
        }
        const mint = new PublicKey(PM_AMM_COLLATERAL_MINT);
        const fromAta = getAssociatedTokenAddressSync(mint, publicKey);
        const toAta = getAssociatedTokenAddressSync(mint, kp.publicKey);
        const rawAmt = BigInt(Math.max(1, Math.round(amt * 1_000_000)));
        const tx = new Transaction();
        tx.add(createAssociatedTokenAccountIdempotentInstruction(publicKey, toAta, kp.publicKey, mint));
        tx.add(createTransferInstruction(fromAta, toAta, publicKey, rawAmt));
        sig = await sendTransaction(tx, connection);
        await confirmSignature(connection, sig, "confirmed");
      } else if (kind === "deposit") {
        if (!publicKey || !sendTransaction) {
          throw new Error("Connect your main Solana wallet to transfer SOL to Trading Account.");
        }
        const lamports = Math.max(1, Math.round(amt * LAMPORTS_PER_SOL));
        const tx = new Transaction().add(
          SystemProgram.transfer({
            fromPubkey: publicKey,
            toPubkey: kp.publicKey,
            lamports,
          })
        );
        sig = await sendTransaction(tx, connection);
        await confirmSignature(connection, sig, "confirmed");
      } else {
        throw new Error("SOL Vault withdraw is deprecated; withdraw SOL directly from Trading Account.");
      }

      if (effectiveAddress) {
        const updated = await buildOnChainTradingAccount(connection, effectiveAddress);
        setAgentWallet(updated);
      }
      const msg =
        kind === "deposit" && surfpool
          ? `Funded ${amt} ${asset} to Trading Account via Surfpool.`
          : `${kind === "deposit" ? "Deposited" : "Withdrew"} ${amt} ${asset} on-chain.`;
      setStatusMsg(msg);
      showToast({
        variant: "success",
        title:
          kind === "deposit" && surfpool
            ? "Surfpool Funded"
            : kind === "deposit"
              ? "Deposit Confirmed"
              : "Withdraw Confirmed",
        message: msg,
        explorerUrl: sig.startsWith("surfpool-")
          ? getExplorerAddressUrl(kp.publicKey.toBase58())
          : getExplorerTxUrl(sig),
      });
    } catch (err: any) {
      const msg = parseSolanaTxError(err);
      setStatusMsg(msg);
      showToast({
        variant: "error",
        title: kind === "deposit" ? "Deposit Failed" : "Withdraw Failed",
        message: msg,
      });
      throw err;
    } finally {
      setVaultBusy(false);
    }
  };

  const handleWithdrawToMainWallet = async (amount: number, asset: DepositAsset) => {
    if (!publicKey || !effectiveAddress || vaultBusy) {
      showToast({
        variant: "error",
        title: "Main Wallet Required",
        message: "Connect your main Solana wallet to withdraw funds.",
      });
      return;
    }
    setVaultBusy(true);
    setStatusMsg(null);
    try {
      const kp = getTradingKeypair(effectiveAddress);
      if (!kp) {
        throw new Error("Trading session locked. Click 'Establish Connection' first.");
      }
      touchTradingSession(effectiveAddress);

      const tx = new Transaction();
      const solBal = await connection.getBalance(kp.publicKey, "confirmed");
      if (asset === "SOL") {
        const requestedLamports = Math.round(amount * 1e9);
        const maxSendable = Math.max(0, solBal - 10_000);
        const lamports = Math.min(requestedLamports, maxSendable);
        if (lamports <= 0) {
          throw new Error("Insufficient SOL balance in Trading Account.");
        }
        tx.add(
          SystemProgram.transfer({
            fromPubkey: kp.publicKey,
            toPubkey: publicKey,
            lamports,
          })
        );
      } else {
        if (solBal < 5_000) {
          throw new Error("Insufficient SOL in Trading Account to pay transaction fee.");
        }
        const mint = new PublicKey(PM_AMM_COLLATERAL_MINT);
        let fromAccount = getAssociatedTokenAddressSync(mint, kp.publicKey);
        const toAta = getAssociatedTokenAddressSync(mint, publicKey);
        const bal = await connection.getTokenAccountBalance(fromAccount, "confirmed").catch(() => null);
        let rawAmt = BigInt(bal?.value?.amount || "0");
        if (rawAmt === 0n) {
          const parsed = await connection
            .getParsedTokenAccountsByOwner(kp.publicKey, { mint }, "confirmed")
            .catch(() => null);
          const tokenAmountOf = (data: unknown): bigint => {
            if (!data || typeof data !== "object" || !("parsed" in data)) return 0n;
            const parsedInfo = (data as { parsed?: { info?: { tokenAmount?: { amount?: string } } } }).parsed;
            return BigInt(parsedInfo?.info?.tokenAmount?.amount || "0");
          };
          const firstNonZero = parsed?.value.find((acc) => tokenAmountOf(acc.account.data) > 0n);
          if (firstNonZero) {
            fromAccount = firstNonZero.pubkey;
            rawAmt = tokenAmountOf(firstNonZero.account.data);
          }
        }
        const targetRaw = BigInt(Math.round(amount * 1e6));
        if (targetRaw <= 0n) {
          throw new Error("Amount must be at least 0.000001.");
        }

        const transferRaw = rawAmt < targetRaw ? rawAmt : targetRaw;
        if (transferRaw <= 0n) {
          throw new Error(`No ${asset} balance found in Trading Account (${kp.publicKey.toBase58().slice(0, 6)}...).`);
        }

        const toAtaInfo = await connection.getAccountInfo(toAta, "confirmed").catch(() => null);
        if (!toAtaInfo) {
          if (solBal < 2_050_000) {
            throw new Error("Trading Account needs ~0.0021 SOL to create destination token account.");
          }
          tx.add(createAssociatedTokenAccountIdempotentInstruction(kp.publicKey, toAta, publicKey, mint));
        }
        tx.add(createTransferInstruction(fromAccount, toAta, kp.publicKey, transferRaw));
      }

      tx.feePayer = kp.publicKey;
      tx.recentBlockhash = (await connection.getLatestBlockhash("confirmed")).blockhash;
      tx.sign(kp);
      const sig = await connection.sendRawTransaction(tx.serialize());
      await confirmSignature(connection, sig, "confirmed");
      const updated = await buildOnChainTradingAccount(connection, effectiveAddress);
      setAgentWallet(updated);
      const msg = `Withdrew ${amount} ${asset} to Main Wallet.`;
      setStatusMsg(msg);
      showToast({
        variant: "success",
        title: "Withdraw Confirmed",
        message: msg,
        explorerUrl: getExplorerTxUrl(sig),
      });
    } catch (err: any) {
      const msg = parseSolanaTxError(err);
      setStatusMsg(msg);
      showToast({ variant: "error", title: "Withdraw Failed", message: msg });
      throw err;
    } finally {
      setVaultBusy(false);
    }
  };

  const solPrice = markPrices.SOL ?? 0;
  const totalDeposited = availableSol;
  const lockedMargin = 0;

  const { totalNotionalUsd, unrealizedPnlUsd } = filledPositions.reduce(
    (acc, pos) => {
      const mark = markPrices[pos.asset] ?? 0;
      const notional = pos.entryNotionalUsd ?? pos.sizeUnits * mark;
      const entry =
        pos.sizeUnits > 0 ? notional / pos.sizeUnits : mark;
      const pnl =
        mark > 0
          ? pos.side === "long"
            ? (mark - entry) * pos.sizeUnits
            : (entry - mark) * pos.sizeUnits
          : 0;
      return {
        totalNotionalUsd: acc.totalNotionalUsd + pos.sizeUnits * (mark > 0 ? mark : entry),
        unrealizedPnlUsd: acc.unrealizedPnlUsd + pnl,
      };
    },
    { totalNotionalUsd: 0, unrealizedPnlUsd: 0 }
  );

  const maintenanceMarginUsd = totalNotionalUsd * 0.03125;
  const portfolioValueUsd = availableUsdc + unrealizedPnlUsd;
  const ratioPct =
    portfolioValueUsd > 0
      ? Math.min(100, (maintenanceMarginUsd / portfolioValueUsd) * 100)
      : 0;
  const accountLeverage =
    portfolioValueUsd > 0 && totalNotionalUsd > 0
      ? totalNotionalUsd / portfolioValueUsd
      : 0;

  const { gateState, openConnectWallet, openEstablishModal } = useTradingSessionGate();

  return (
    <div className="flex flex-col gap-3 border border-border bg-card rounded-xl p-3.5">
      <div className="grid grid-cols-2 gap-2">
        <ActionButton
          variant="warmGold"
          onClick={() => setDepositInfoOpen(true)}
          className="py-1.5 px-3"
        >
          Deposit
        </ActionButton>
        {gateState === "disconnected" ? (
          <Button variant="secondary" size="sm" onClick={openConnectWallet}>
            Connect
          </Button>
        ) : gateState === "locked" ? (
          <Button variant="secondary" size="sm" onClick={openEstablishModal}>
            Unlock
          </Button>
        ) : (
          <Button
            variant="secondary"
            size="sm"
            disabled={vaultBusy || !publicKey}
            onClick={() => setWithdrawOpen(true)}
            title="Withdraw Trading Account funds back to Main Wallet"
          >
            {vaultBusy ? "Processing..." : "Withdraw"}
          </Button>
        )}
      </div>

      <DepositModal
        open={depositInfoOpen}
        onClose={() => setDepositInfoOpen(false)}
        availableSol={availableSol}
        availableUsdc={availableUsdc}
        busy={vaultBusy}
        airdropping={airdropping}
        statusMsg={statusMsg}
        onDeposit={async (amt, selectedAsset) => {
          setVaultAmountSol(String(amt));
          await handleVaultAction("deposit", amt, selectedAsset);
        }}
        onAirdropSol={handleAirdropSol}
      />

      <WithdrawModal
        open={withdrawOpen}
        onClose={() => setWithdrawOpen(false)}
        mainWalletAddress={publicKey?.toBase58() ?? ""}
        availableSol={availableSol}
        availableUsdc={availableUsdc}
        busy={vaultBusy}
        statusMsg={statusMsg}
        onWithdraw={handleWithdrawToMainWallet}
      />

      {statusMsg && <div className="text-[10.5px] text-muted">{statusMsg}</div>}

      <UnifiedAccountSummary
        ratioPct={ratioPct}
        portfolioValueUsd={portfolioValueUsd}
        unrealizedPnlUsd={unrealizedPnlUsd}
        maintenanceMarginUsd={maintenanceMarginUsd}
        leverage={accountLeverage}
        usdcBalance={agentWallet?.splBalances?.usdc ?? 0}
      />
    </div>
  );
}
