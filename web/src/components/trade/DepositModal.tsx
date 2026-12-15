import { useEffect, useState } from "react";
import { useConnection, useWallet } from "@solana/wallet-adapter-react";
import { LAMPORTS_PER_SOL, PublicKey } from "@solana/web3.js";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import { AlertBanner, Button, IconButton, Modal, Select } from "../ui";
import { CloseIcon, TokenBadge } from "../ui/Icons";
import { getActiveRpcPreset, PM_AMM_COLLATERAL_MINT } from "../../config";
import { isSurfpoolRpc } from "../../lib/tradingAccount";
import { useTradingSessionGate } from "../../hooks/useTradingSessionGate";

export type DepositAsset = "USDC" | "SOL";

interface DepositModalProps {
  open: boolean;
  onClose: () => void;
  availableSol: number;
  availableUsdc: number;
  busy: boolean;
  airdropping: boolean;
  statusMsg?: string | null;
  onDeposit: (amount: number, asset: DepositAsset) => Promise<void> | void;
  onAirdropSol: () => Promise<void> | void;
}

export function DepositModal({
  open,
  onClose,
  availableSol,
  availableUsdc,
  busy,
  airdropping,
  statusMsg,
  onDeposit,
  onAirdropSol,
}: DepositModalProps) {
  const isSurfpool = isSurfpoolRpc();
  const activeRpc = getActiveRpcPreset();
  const isDevnet = activeRpc.id === "devnet" || activeRpc.rpcUrl.includes("devnet");
  const chainLabel = isSurfpool
    ? "Surfpool Local (Instant)"
    : isDevnet
    ? "Solana Devnet"
    : "Solana Mainnet";

  const [asset, setAsset] = useState<DepositAsset>("USDC");
  const [amount, setAmount] = useState(isDevnet ? "1" : "100");
  const { connection } = useConnection();
  const { publicKey } = useWallet();
  const [mainWalletBal, setMainWalletBal] = useState<{ sol: number; usdc: number } | null>(null);
  const { gateState, openConnectWallet, openEstablishModal } = useTradingSessionGate();

  useEffect(() => {
    if (!open || isSurfpool || !publicKey) {
      setMainWalletBal(null);
      return;
    }
    let cancelled = false;
    const readSpl = async (mintAddr: string) => {
      try {
        const ata = getAssociatedTokenAddressSync(new PublicKey(mintAddr), publicKey);
        const res = await connection.getTokenAccountBalance(ata, "confirmed");
        return Number(res.value.uiAmount ?? 0);
      } catch {
        return 0;
      }
    };
    Promise.all([
      connection.getBalance(publicKey, "confirmed").then((l) => l / LAMPORTS_PER_SOL).catch(() => 0),
      readSpl(PM_AMM_COLLATERAL_MINT),
    ]).then(([sol, usdc]) => {
      if (!cancelled) setMainWalletBal({ sol, usdc });
    });
    return () => {
      cancelled = true;
    };
  }, [open, isSurfpool, publicKey, connection]);

  if (!open) return null;

  const maxBalance = mainWalletBal
    ? asset === "SOL"
      ? mainWalletBal.sol
      : mainWalletBal.usdc
    : asset === "SOL"
    ? availableSol
    : availableUsdc;
  const parsedAmount = Number(amount) || 0;
  const canSubmit = gateState === "unlocked" && parsedAmount > 0 && !busy;
  const highHotBalance = availableUsdc > 1000;

  const handleSubmit = async () => {
    if (!canSubmit) return;
    try {
      await onDeposit(parsedAmount, asset);
      onClose();
    } catch {
      // Keep modal open so statusMsg / error alert remains visible
    }
  };

  return (
    <Modal open onClose={onClose} size="md" className="p-6 space-y-4">
      <div className="flex justify-end">
        <IconButton variant="ghost" size="sm" onClick={onClose} label="Close deposit dialog">
          <CloseIcon size={16} />
        </IconButton>
      </div>

        <div className="flex flex-col items-center text-center gap-2 -mt-2">
          <TokenBadge symbol={asset.toLowerCase()} size={36} />
          <h2 className="text-lg font-semibold text-ink">
            {isSurfpool ? `Fund ${asset} on Surfpool` : `Deposit ${asset} to Enable Trading`}
          </h2>
          <p className="text-xs text-muted">
            {isSurfpool
              ? "Instantly credits your deterministic Trading Account via Surfpool local RPC (no wallet popup)."
              : "Funds lock in your on-chain PDA vault to enable perp & outcome trading."}
          </p>
        </div>

        <div className="space-y-2.5 pt-1">
          <div className="flex items-center justify-between rounded-xl border border-border bg-card px-3.5 py-2.5 text-xs">
            <span className="text-muted">Asset</span>
            <Select
              value={asset}
              onChange={(next) => {
                setAsset(next);
                setAmount(next === "SOL" ? "1" : "100");
              }}
              size="sm"
              variant="ghost"
              align="right"
              menuMinWidth={200}
              options={[
                { value: "USDC", label: "USDC (Perps & pm-AMM)" },
                { value: "SOL", label: "SOL (Gas / Rent)" },
              ]}
              className="px-1.5 py-0.5 font-semibold text-ink"
            />
          </div>

          <div className="flex items-center justify-between rounded-xl border border-border bg-card px-3.5 py-2.5 text-xs">
            <span className="text-muted">Deposit Chain</span>
            <span className="font-semibold text-ink">{chainLabel}</span>
          </div>

          <div className="flex items-center justify-between gap-3 rounded-xl border border-border bg-card px-3.5 py-2.5 text-xs">
            <span className="text-muted shrink-0">Amount</span>
            <input
              type="number"
              min="0.01"
              step="0.05"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              className="w-full bg-transparent text-right font-mono text-ink outline-none"
              placeholder="0.00"
            />
            <button
              type="button"
              onClick={() => setAmount(maxBalance > 0 ? maxBalance.toFixed(4) : asset === "SOL" ? "1" : "100")}
              className="shrink-0 font-mono text-[11px] font-semibold text-mint hover:underline cursor-pointer"
            >
              MAX: {maxBalance.toFixed(2)}
            </button>
          </div>
        </div>

        {highHotBalance && (
          <AlertBanner variant="warning">
            Trading Account holds ${availableUsdc.toFixed(2)} USDC. Keep only active trading
            collateral here and sweep idle funds back to your main wallet.
          </AlertBanner>
        )}

        {statusMsg && <AlertBanner variant="info">{statusMsg}</AlertBanner>}

        <div className="space-y-2 pt-1">
          {gateState === "disconnected" ? (
            <Button variant="primary" size="lg" onClick={openConnectWallet} className="w-full">
              Connect Wallet
            </Button>
          ) : gateState === "locked" ? (
            <Button variant="primary" size="lg" onClick={openEstablishModal} className="w-full">
              Establish Connection
            </Button>
          ) : (
            <Button
              variant="primary"
              size="lg"
              disabled={!canSubmit}
              onClick={handleSubmit}
              className="w-full"
            >
              {busy ? "Confirming on-chain..." : "Deposit"}
            </Button>
          )}

          {gateState === "unlocked" && availableSol < 0.05 && (
            <Button
              variant="secondary"
              size="md"
              disabled={airdropping}
              onClick={onAirdropSol}
              className="w-full text-mint"
            >
              {airdropping ? "Requesting 1 SOL..." : "Need SOL? Airdrop 1 SOL"}
            </Button>
          )}
        </div>
    </Modal>
  );
}
