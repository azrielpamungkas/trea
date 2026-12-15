import React, { useEffect, useState } from "react";
import { Connection, PublicKey } from "@solana/web3.js";
import { useWallet } from "@solana/wallet-adapter-react";
import {
  PERP_PM_RESOLVER_PROGRAM_ID,
  RECLAIM_ORG_ID,
  SOLANA_RPC_URL,
  getExplorerTxUrl,
} from "../../config";
import {
  buildResolveWithZkTlsTx,
  type MarketRuleInfo,
} from "../../lib/trea-hedge";
import { getTradingKeypair, touchTradingSession } from "../../lib/tradingAccount";
import { useTradingSessionGate } from "../../hooks/useTradingSessionGate";
import { assertTradingAccountSolBalance, signAndSendTxWithKeypair } from "../../lib/pmAmmExec";
import { useToastStore } from "../../store/useToastStore";
import { useAppStore } from "../../store/useAppStore";
import { Select, StatusBadge } from "../ui";

interface VerifiedProofState {
  mode: "live";
  orgId: string;
  programId: string;
  sourceUrl: string;
  provider: string;
  witnessAddress: string;
  timestampS: number;
  epoch: number;
  extractedParameterValues: Record<string, string>;
  claimInfoHashHex: string;
  proofSignatureHex: string;
  proofPayloadBase64: string;
}

interface ReclaimVerifyPanelProps {
  marketId: string;
  rule: MarketRuleInfo;
  resolved: boolean;
  expired: boolean;
  connection: Connection;
  onResolved: () => Promise<void> | void;
}

function hexToBytes(hex: string): Uint8Array {
  const clean = hex.replace(/^0x/i, "");
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

export function ReclaimVerifyPanel({
  marketId,
  rule,
  resolved,
  expired,
  connection,
  onResolved,
}: ReclaimVerifyPanelProps) {
  const wallet = useWallet();
  const showToast = useToastStore((s) => s.showToast);
  const { gateState, openConnectWallet, openEstablishModal } = useTradingSessionGate();

  const envDefaultLive =
    String((import.meta as any).env?.VITE_ZKTLS_MODE || "").toLowerCase() === "live";
  const [liveConfigured, setLiveConfigured] = useState(envDefaultLive);
  const [conditionMatched, setConditionMatched] = useState(true);
  const [verifying, setVerifying] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [proof, setProof] = useState<VerifiedProofState | null>(null);
  const [error, setError] = useState<string | null>(null);

  const sourceUrl = rule.sourceUrl || "https://www.federalreserve.gov/newsevents/pressreleases.htm";

  useEffect(() => {
    let active = true;
    fetch("/api/reclaim/config")
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (!active || !data) return;
        if (typeof data.liveConfigured === "boolean") {
          setLiveConfigured(data.liveConfigured);
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  const handleVerifyProof = async () => {
    setError(null);
    setVerifying(true);
    try {
      let verified: VerifiedProofState | null = null;
      const res = await fetch("/api/reclaim/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          sourceUrl,
          conditionHashHex: rule.conditionHashHex,
          mode: "live",
        }),
      }).catch(() => null);

      if (!res) {
        throw new Error("Reclaim backend unreachable. Start the backend server and retry.");
      }
      if (!res.ok) {
        const errBody = await res.json().catch(() => ({}));
        throw new Error(errBody?.error || `Reclaim API error (${res.status})`);
      }
      verified = (await res.json()) as VerifiedProofState;

      setProof(verified);
      showToast({
        variant: "success",
        title: "Reclaim zkTLS Proof Verified",
        message: `Generated live zkFetch proof bound to ${PERP_PM_RESOLVER_PROGRAM_ID.slice(0, 8)}...`,
      });
    } catch (err: any) {
      setError(err?.message || "Failed to generate Reclaim zkTLS proof");
    } finally {
      setVerifying(false);
    }
  };

  const handleResolveOnChain = async () => {
    if (!proof) return;
    setError(null);
    setSubmitting(true);
    try {
      const activeKp = getTradingKeypair(wallet.publicKey?.toBase58() || "");
      if (!activeKp) {
        throw new Error("Trading session locked. Click 'Establish Connection' first.");
      }
      touchTradingSession(wallet.publicKey?.toBase58() || "");
      await assertTradingAccountSolBalance(connection, activeKp.publicKey, 5_000_000);

      const { tx } = await buildResolveWithZkTlsTx({
        connection,
        payer: activeKp.publicKey,
        pmMarket: new PublicKey(marketId),
        claimInfoHash: hexToBytes(proof.claimInfoHashHex),
        proofSignature: hexToBytes(proof.proofSignatureHex),
        proofPayload: base64ToBytes(proof.proofPayloadBase64),
        conditionMatched,
      });

      const sig = await signAndSendTxWithKeypair(connection, tx, activeKp);

      showToast({
        variant: "success",
        title: "Market Resolved via Reclaim zkTLS",
        message: `Submitted resolve_with_zktls to ${PERP_PM_RESOLVER_PROGRAM_ID.slice(0, 8)}...`,
        explorerUrl: getExplorerTxUrl(sig),
      });
      await onResolved();
    } catch (err: any) {
      const msg = err?.message || "On-chain resolve_with_zktls failed";
      setError(msg);
      showToast({
        variant: "error",
        title: "zkTLS Resolution Failed",
        message: msg,
      });
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="rounded-xl border border-border bg-panel p-5 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <svg
            className="h-4 w-4 text-mint"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            aria-hidden="true"
          >
            <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
            <path d="m9 12 2 2 4-4" />
          </svg>
          <h3 className="text-sm font-semibold text-ink">
            Reclaim Protocol zkTLS Verification
          </h3>
        </div>
        <StatusBadge variant={resolved ? "neutral" : proof ? "emerald" : "neutral"}>
          {resolved ? "RESOLVED ON-CHAIN" : proof ? "PROOF READY" : "ZKTLS ORACLE"}
        </StatusBadge>
      </div>

      <div className="grid grid-cols-1 gap-2 rounded-lg border border-border bg-surface p-3 text-xs sm:grid-cols-2">
        <div>
          <span className="text-[11px] text-muted">trea_hedge Program ID</span>
          <div className="font-mono text-ink truncate" title={PERP_PM_RESOLVER_PROGRAM_ID}>
            {PERP_PM_RESOLVER_PROGRAM_ID}
          </div>
        </div>
        <div>
          <span className="text-[11px] text-muted">Reclaim Org ID</span>
          <div className="font-mono text-mint truncate" title={RECLAIM_ORG_ID}>
            {RECLAIM_ORG_ID}
          </div>
        </div>
        <div className="sm:col-span-2">
          <span className="text-[11px] text-muted">Attested Source URL</span>
          <div className="font-mono text-ink truncate" title={sourceUrl}>
            {sourceUrl}
          </div>
        </div>
        {rule.conditionHashHex && (
          <div className="sm:col-span-2">
            <span className="text-[11px] text-muted">On-Chain Condition Hash (SHA-256)</span>
            <div className="font-mono text-muted truncate" title={rule.conditionHashHex}>
              0x{rule.conditionHashHex}
            </div>
          </div>
        )}
      </div>

      {!resolved && (
        <div className="space-y-3">
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-[11px] text-muted">Verification Mode</label>
              <div className="flex h-[34px] items-center rounded-lg border border-border bg-surface px-3 text-xs text-ink">
                {liveConfigured
                  ? "Live zkFetch (@reclaimprotocol/zk-fetch)"
                  : "Live zkFetch (configure Reclaim API keys)"}
              </div>
            </div>
            <div>
              <label className="mb-1 block text-[11px] text-muted">Attested Outcome</label>
              <Select
                value={conditionMatched ? "matched" : "not_matched"}
                onChange={(val) => setConditionMatched(val === "matched")}
                options={[
                  { value: "matched", label: "Condition Matched (YES)" },
                  { value: "not_matched", label: "Condition Not Matched (NO)" },
                ]}
                className="w-full py-2"
              />
            </div>
          </div>

          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              disabled={verifying || !liveConfigured}
              onClick={handleVerifyProof}
              className="cursor-pointer rounded-lg border border-mint/60 bg-mint/15 px-3.5 py-2 text-xs font-semibold text-mint hover:bg-mint/25 disabled:opacity-50"
            >
              {verifying ? "Verifying via Reclaim..." : "1. Generate & Verify Reclaim Proof"}
            </button>

            {proof && (
              gateState === "disconnected" ? (
                <button
                  type="button"
                  onClick={openConnectWallet}
                  className="cursor-pointer rounded-lg bg-mint px-3.5 py-2 text-xs font-semibold text-surface hover:bg-mint-hover"
                >
                  Connect Wallet
                </button>
              ) : gateState === "locked" ? (
                <button
                  type="button"
                  onClick={openEstablishModal}
                  className="cursor-pointer rounded-lg bg-gold px-3.5 py-2 text-xs font-semibold text-surface hover:opacity-90"
                >
                  Establish Connection
                </button>
              ) : (
                <button
                  type="button"
                  disabled={submitting || !expired}
                  onClick={handleResolveOnChain}
                  className="cursor-pointer rounded-lg bg-mint px-3.5 py-2 text-xs font-semibold text-surface hover:bg-mint-hover disabled:cursor-not-allowed disabled:opacity-45"
                >
                  {submitting ? "Submitting On-Chain..." : "2. Submit Proof & Resolve On-Chain"}
                </button>
              )
            )}
          </div>

          {proof && !expired && (
            <p className="text-[11px] text-muted">
              Proof is ready. On-chain <code className="text-ink">resolve_with_zktls</code> unlocks after market expiry ({new Date(rule.expiry * 1000).toLocaleString()}).
            </p>
          )}
        </div>
      )}

      {proof && (
        <div className="rounded-lg border border-border bg-surface p-3 text-[11px] space-y-1.5 font-mono">
          <div className="flex justify-between text-muted">
            <span>Witness</span>
            <span className="text-ink">{proof.witnessAddress.slice(0, 14)}...{proof.witnessAddress.slice(-6)}</span>
          </div>
          <div className="flex justify-between text-muted">
            <span>Claim Info Hash</span>
            <span className="text-mint">0x{proof.claimInfoHashHex.slice(0, 16)}...</span>
          </div>
          <div className="flex justify-between text-muted">
            <span>Proof Signature (64B)</span>
            <span className="text-ink">0x{proof.proofSignatureHex.slice(0, 16)}...</span>
          </div>
          <div className="flex justify-between text-muted">
            <span>Extracted Params</span>
            <span className="text-ink">{JSON.stringify(proof.extractedParameterValues)}</span>
          </div>
        </div>
      )}

      {error && (
        <div className="rounded-lg border border-short/40 bg-short/10 px-3 py-2 text-xs text-short">
          {error}
        </div>
      )}
    </div>
  );
}
