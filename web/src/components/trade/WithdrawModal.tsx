import { useState } from "react";
import { AlertBanner, Button, IconButton, Modal, Select } from "../ui";
import { CloseIcon, TokenBadge } from "../ui/Icons";
import { useTradingSessionGate } from "../../hooks/useTradingSessionGate";
import type { DepositAsset } from "./DepositModal";

interface WithdrawModalProps {
  open: boolean;
  onClose: () => void;
  mainWalletAddress: string;
  availableSol: number;
  availableUsdc: number;
  busy: boolean;
  statusMsg?: string | null;
  onWithdraw: (amount: number, asset: DepositAsset) => Promise<void> | void;
}

function shortenAddr(addr: string): string {
  if (!addr || addr.length < 10) return addr;
  return `${addr.slice(0, 4)}...${addr.slice(-4)}`;
}

export function WithdrawModal({
  open,
  onClose,
  mainWalletAddress,
  availableSol,
  availableUsdc,
  busy,
  statusMsg,
  onWithdraw,
}: WithdrawModalProps) {
  const [asset, setAsset] = useState<DepositAsset>("USDC");
  const [amount, setAmount] = useState("");
  const { gateState, openConnectWallet, openEstablishModal } = useTradingSessionGate();

  if (!open) return null;

  const maxBalance =
    asset === "SOL"
      ? Math.max(0, availableSol - 0.0001)
      : availableUsdc;

  const parsedAmount = Number(amount) || 0;
  const canSubmit =
    gateState === "unlocked" &&
    Boolean(mainWalletAddress) &&
    parsedAmount > 0 &&
    parsedAmount <= maxBalance + 1e-6 &&
    !busy;

  const handleSubmit = async () => {
    if (!canSubmit) return;
    try {
      await onWithdraw(parsedAmount, asset);
      onClose();
    } catch {
      // Keep modal open so error statusMsg remains visible
    }
  };

  return (
    <Modal open onClose={onClose} size="md" className="p-6 space-y-4">
      <div className="flex justify-end">
        <IconButton variant="ghost" size="sm" onClick={onClose} label="Close withdraw dialog">
          <CloseIcon size={16} />
        </IconButton>
      </div>

      <div className="flex flex-col items-center text-center gap-2 -mt-2">
        <TokenBadge symbol={asset.toLowerCase()} size={36} />
        <h2 className="text-lg font-semibold text-ink">
          Withdraw {asset} to Main Wallet
        </h2>
        <p className="text-xs text-muted">
          Transfers funds from your Trading Account back to your connected Main Wallet.
        </p>
      </div>

      <div className="space-y-2.5 pt-1">
        <div className="flex items-center justify-between rounded-xl border border-border bg-card px-3.5 py-2.5 text-xs">
          <span className="text-muted">Asset</span>
          <Select
            value={asset}
            onChange={(next) => {
              setAsset(next);
              setAmount("");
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
          <span className="text-muted">Destination</span>
          <span className="font-mono font-semibold text-ink">
            {mainWalletAddress ? shortenAddr(mainWalletAddress) : "Not connected"}
          </span>
        </div>

        <div className="flex items-center justify-between gap-3 rounded-xl border border-border bg-card px-3.5 py-2.5 text-xs">
          <span className="text-muted shrink-0">Amount</span>
          <input
            type="number"
            min="0.0001"
            step="any"
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            className="w-full bg-transparent text-right font-mono text-ink outline-none"
            placeholder="0.00"
          />
          <button
            type="button"
            onClick={() => setAmount(maxBalance > 0 ? maxBalance.toFixed(4) : "0")}
            className="shrink-0 font-mono text-[11px] font-semibold text-mint hover:underline cursor-pointer"
          >
            MAX: {maxBalance.toFixed(2)}
          </button>
        </div>
      </div>

      {parsedAmount > maxBalance + 1e-6 && (
        <AlertBanner variant="warning">
          Requested amount exceeds available {asset} balance ({maxBalance.toFixed(4)}).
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
            {busy ? "Processing..." : `Withdraw ${asset}`}
          </Button>
        )}
      </div>
    </Modal>
  );
}
