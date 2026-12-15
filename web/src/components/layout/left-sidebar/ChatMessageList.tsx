import { useEffect, useRef, useState } from "react";
import { ThinkingOrb } from "thinking-orbs";
import { ChevronDownIcon, CheckIcon, PlayIcon, TokenBadge, TextWithArrows } from "../../ui/Icons";
import { ChatMessage, PromptShortcut, StrategyPreview } from "../../../types";
import { MessageMarkdown } from "./MessageMarkdown";
import { DecisionArtifactCard } from "./DecisionArtifactCard";

interface ChatMessageListProps {
  messages: ChatMessage[];
  loading: boolean;
  shortcuts?: PromptShortcut[];
  onSelectShortcut?: (shortcut: PromptShortcut) => void;
  onDeployStrategy?: (strategy: StrategyPreview) => void;
  onOpenStrategyDrawer?: (
    strategy: StrategyPreview,
    messageId: string,
    status?: "pending" | "confirmed" | "cancelled"
  ) => void;
}

export function ChatMessageList({
  messages,
  loading,
  shortcuts = [],
  onSelectShortcut,
  onDeployStrategy,
  onOpenStrategyDrawer,
}: ChatMessageListProps) {
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const [expandedCalls, setExpandedCalls] = useState<Record<string, boolean>>({});

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, loading]);

  return (
    <div className="flex-1 min-h-0 overflow-y-auto px-3 py-3 space-y-3">
      {messages.map((msg) => {
        const callCount = msg.toolCalls?.length || 0;
        const isCallsOpen = Boolean(expandedCalls[msg.id]);
        const isUser = msg.sender === "user";

        return (
          <div
            key={msg.id}
            className={`flex flex-col gap-1.5 ${isUser ? "items-end" : "items-start"}`}
          >
            {msg.sender === "treasol" && callCount > 0 && msg.toolCalls && (
              <div className="w-full max-w-[92%]">
                <button
                  type="button"
                  data-testid="chat-call-service-toggle"
                  className="inline-flex items-center gap-1 py-0.5 text-[11px] font-medium text-muted/80 hover:text-ink transition-colors cursor-pointer bg-transparent border-0"
                  onClick={() =>
                    setExpandedCalls((prev) => ({
                      ...prev,
                      [msg.id]: !prev[msg.id],
                    }))
                  }
                  aria-expanded={isCallsOpen}
                >
                  <span>{callCount === 1 ? "Call Service" : `${callCount} Call Service`}</span>
                  <span className={`transition-transform ${isCallsOpen ? "rotate-180" : ""}`}>
                    <ChevronDownIcon size={11} />
                  </span>
                </button>

                {isCallsOpen && (
                  <div className="mt-1 pl-2 space-y-1">
                    {msg.toolCalls.map((tc, idx) => (
                      <div
                        key={idx}
                        className="flex items-center justify-between gap-2 py-0.5 text-[11px]"
                      >
                        <span className="font-mono text-muted shrink-0">
                          {tc.category === "tx" ? "TX" : tc.category === "strategy" ? "CRON" : "MCP"}
                          : {tc.tool}
                        </span>
                        <span className="text-muted/75 truncate flex-1" title={tc.summary}>
                          {tc.summary}
                        </span>
                        {tc.result?.explorerUrl && (
                          <a
                            href={tc.result.explorerUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="text-mint hover:underline font-mono text-[11px] shrink-0"
                          >
                            Explorer ↗
                          </a>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            <div
              className={`max-w-[92%] rounded-test px-3 py-2 text-xs ${
                isUser ? "bg-mint/15 border border-mint/30 text-ink" : "text-ink"
              }`}
            >
              <div className="space-y-1.5 break-words">
                {isUser ? (
                  <p className="leading-relaxed whitespace-pre-wrap">{msg.text}</p>
                ) : (
                  <MessageMarkdown content={msg.text} />
                )}
              </div>

              <span
                className={`block mt-1 text-[10px] font-mono ${
                  isUser ? "text-right text-mint/70" : "text-muted"
                }`}
              >
                {msg.timestamp}
              </span>
            </div>

            {msg.sender === "treasol" && msg.id.startsWith("welcome-") && shortcuts.length > 0 && onSelectShortcut && (
              <div className="flex flex-wrap items-center gap-1.5 max-w-[95%] pt-0.5">
                {shortcuts.map((sc) => (
                  <button
                    key={sc.id}
                    type="button"
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-card border border-border text-[11px] font-medium text-muted hover:text-ink hover:bg-hover transition-colors cursor-pointer whitespace-nowrap"
                    onClick={() => onSelectShortcut(sc)}
                    title={sc.prompt}
                  >
                    <span className="inline-flex items-center justify-center shrink-0">
                      <TokenBadge symbol={sc.iconType} />
                    </span>
                    <span>
                      <TextWithArrows text={sc.label} />
                    </span>
                  </button>
                ))}
              </div>
            )}

            {msg.sender === "treasol" && msg.artifact && (
              <DecisionArtifactCard artifact={msg.artifact} />
            )}

            {msg.sender === "treasol" && msg.provenance && (
              <div className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md bg-card border border-border text-[10px] text-muted">
                <span className="inline-flex items-center text-mint" aria-hidden="true">
                  <CheckIcon size={9} />
                </span>
                <span className="font-mono" title={msg.provenance.digest}>
                  sha256:{msg.provenance.digest.slice(0, 8)}
                </span>
                {msg.provenance.onChainStatus === "confirmed" && msg.provenance.explorerUrl ? (
                  <a
                    href={msg.provenance.explorerUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="text-mint hover:underline font-medium"
                    title={`SPL Memo Tx: ${msg.provenance.txSignature || ""}`}
                  >
                    On-Chain Memo ↗
                  </a>
                ) : (
                  <span
                    className="text-muted"
                    title="Digest SHA-256 tersimpan di audit log lokal; bukti SPL Memo on-chain dicatat saat eksekusi trade"
                  >
                    Local SHA-256
                  </span>
                )}
              </div>
            )}

            {msg.sender === "treasol" && msg.strategy && msg.strategyStatus === "confirmed" && (
              <div className="flex items-center justify-between gap-2 w-full max-w-[92%] px-2.5 py-1.5 rounded-lg bg-mint/10 border border-mint/30 text-[11px]">
                <span className="text-mint font-medium truncate">
                  Strategy Saved · {msg.strategy.venue}
                </span>
                <div className="flex items-center gap-2 shrink-0">
                  {onOpenStrategyDrawer && (
                    <button
                      type="button"
                      className="text-ink hover:text-mint hover:underline cursor-pointer"
                      onClick={() => onOpenStrategyDrawer(msg.strategy!, msg.id, "confirmed")}
                    >
                      Inspect ↗
                    </button>
                  )}
                  {onDeployStrategy && (
                    <button
                      type="button"
                      className="inline-flex items-center gap-1 text-mint hover:underline font-medium cursor-pointer"
                      onClick={() => onDeployStrategy(msg.strategy!)}
                    >
                      <PlayIcon size={10} />
                      <span>Run Tick</span>
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>
        );
      })}

      {loading && (
        <div className="flex flex-col items-start">
          <div className="inline-flex items-center gap-2 px-3 py-2 rounded-xl bg-card border border-border text-xs text-muted">
            <ThinkingOrb state="solving" size={20} theme="dark" color="var(--text-primary)" />
            <span>Reasoning &amp; executing...</span>
          </div>
        </div>
      )}

      <div ref={messagesEndRef} />
    </div>
  );
}
