import React, { useCallback, useEffect, useRef, useState } from "react";
import { spawn, type ChildProcess } from "child_process";
import fs from "fs";
import os from "os";
import path from "path";
import { fileURLToPath } from "url";
import { Box, Text, render, useApp, useInput } from "ink";
import { loadRootEnv } from "./env.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
loadRootEnv();

type WorkerId = "oracle" | "lp" | "indexer";
type TabId = WorkerId | "overview";

interface WorkerSpec {
  id: WorkerId;
  label: string;
  scriptPath: string;
}

interface WorkerState {
  status: "starting" | "running" | "stopped" | "error";
  pid: number | null;
  restarts: number;
  lastLine: string;
  logs: string[];
}

const MAX_LOG_LINES = 200;
const VIEW_LOG_ROWS = Math.max(20, (process.stdout.rows || 42) - 9);

function copyToClipboard(text: string): void {
  if (!text) return;
  try {
    const proc = spawn("pbcopy", [], { stdio: ["pipe", "ignore", "ignore"] });
    proc.stdin.write(text);
    proc.stdin.end();
  } catch {
    // Ignore clipboard errors on non-macOS
  }
}

function resolveHeliusRpc(): { rpcUrl: string; displayHost: string } {
  const rawHost = (process.env.HELIUS_URL || "devnet.helius-rpc.com")
    .trim()
    .replace(/^https?:\/\//i, "")
    .replace(/^wss?:\/\//i, "")
    .replace(/\/+$/, "");
  const key = (process.env.HELIUS_API_KEY || "").trim();
  const rpcUrl = key ? `https://${rawHost}/?api-key=${key}` : "https://api.devnet.solana.com";
  return { rpcUrl, displayHost: key ? `${rawHost} (Helius)` : "api.devnet.solana.com" };
}

function redactSecrets(line: string): string {
  return line.replace(/api[-_]key=[^&\s"']+/gi, "api-key=***");
}

const WORKERS: WorkerSpec[] = [
  { id: "oracle", label: "TreaOracle", scriptPath: path.resolve(__dirname, "trea-oracle-bot.ts") },
  { id: "lp", label: "LP Keeper", scriptPath: path.resolve(__dirname, "lp-vault-keeper.ts") },
  { id: "indexer", label: "Indexer", scriptPath: path.resolve(__dirname, "perps-indexer.ts") },
];

const BASE58_ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

function encodeBase58(bytes: Uint8Array): string {
  const digits = [0];
  for (let i = 0; i < bytes.length; i++) {
    let carry = bytes[i];
    for (let j = 0; j < digits.length; j++) {
      carry += digits[j] << 8;
      digits[j] = carry % 58;
      carry = (carry / 58) | 0;
    }
    while (carry > 0) {
      digits.push(carry % 58);
      carry = (carry / 58) | 0;
    }
  }
  let out = "";
  for (let i = 0; i < bytes.length && bytes[i] === 0; i++) out += "1";
  for (let i = digits.length - 1; i >= 0; i--) out += BASE58_ALPHABET[digits[i]];
  return out;
}

function loadKeeperPubkey(): string | null {
  try {
    const rawPath = process.env.KEEPER_KEYPAIR_PATH || "~/.config/solana/id.json";
    const resolved = rawPath.startsWith("~/") ? path.join(os.homedir(), rawPath.slice(2)) : rawPath;
    const secret = JSON.parse(fs.readFileSync(resolved, "utf8")) as number[];
    if (!Array.isArray(secret) || secret.length < 64) return null;
    return encodeBase58(Uint8Array.from(secret.slice(32, 64)));
  } catch {
    return null;
  }
}

function KeeperApp() {
  const { exit } = useApp();
  const { rpcUrl, displayHost } = resolveHeliusRpc();
  const [activeTab, setActiveTab] = useState<TabId>("oracle");
  const [scrollOffset, setScrollOffset] = useState(0);
  const [copiedNotice, setCopiedNotice] = useState<string | null>(null);
  const [keeperPubkey] = useState<string | null>(() => loadKeeperPubkey());
  const [keeperSol, setKeeperSol] = useState<number | null>(null);
  const procsRef = useRef<Partial<Record<WorkerId, ChildProcess>>>({});

  const [states, setStates] = useState<Record<WorkerId, WorkerState>>({
    oracle: { status: "starting", pid: null, restarts: 0, lastLine: "Booting...", logs: [] },
    lp: { status: "starting", pid: null, restarts: 0, lastLine: "Booting...", logs: [] },
    indexer: { status: "starting", pid: null, restarts: 0, lastLine: "Booting...", logs: [] },
  });

  const appendLog = useCallback((id: WorkerId, text: string, isErr = false) => {
    const lines = text
      .split(/\r?\n/)
      .map((l) => redactSecrets(l.trimEnd()))
      .filter(Boolean);
    if (lines.length === 0) return;
    setStates((prev) => {
      const cur = prev[id];
      const ts = new Date().toLocaleTimeString([], { hour12: false });
      const stamped = lines.map((l) => `${ts} ${isErr ? "[err] " : ""}${l}`);
      const nextLogs = [...cur.logs, ...stamped].slice(-MAX_LOG_LINES);
      return {
        ...prev,
        [id]: {
          ...cur,
          lastLine: lines[lines.length - 1],
          logs: nextLogs,
        },
      };
    });
  }, []);

  const startWorker = useCallback(
    (spec: WorkerSpec, isRestart = false) => {
      const existing = procsRef.current[spec.id];
      if (existing && !existing.killed) {
        existing.kill("SIGTERM");
      }

      const child = spawn("npx", ["tsx", spec.scriptPath], {
        cwd: path.resolve(__dirname, ".."),
        env: {
          ...process.env,
          SOLANA_RPC_URL: process.env.SOLANA_RPC_URL || rpcUrl,
          TREA_ORACLE_RPC_URL: process.env.TREA_ORACLE_RPC_URL || rpcUrl,
        },
        stdio: ["ignore", "pipe", "pipe"],
      });

      procsRef.current[spec.id] = child;
      setStates((prev) => ({
        ...prev,
        [spec.id]: {
          ...prev[spec.id],
          status: "running",
          pid: child.pid ?? null,
          restarts: isRestart ? prev[spec.id].restarts + 1 : prev[spec.id].restarts,
        },
      }));

      child.stdout?.on("data", (chunk: Buffer) => appendLog(spec.id, chunk.toString("utf8"), false));
      child.stderr?.on("data", (chunk: Buffer) => appendLog(spec.id, chunk.toString("utf8"), true));
      child.on("exit", (code, signal) => {
        setStates((prev) => ({
          ...prev,
          [spec.id]: {
            ...prev[spec.id],
            status: code === 0 || signal === "SIGTERM" ? "stopped" : "error",
            pid: null,
            lastLine: `Exited (code=${code ?? "null"}, signal=${signal ?? "none"})`,
          },
        }));
      });
    },
    [appendLog, rpcUrl]
  );

  const stopAll = useCallback(() => {
    for (const spec of WORKERS) {
      const p = procsRef.current[spec.id];
      if (p && !p.killed) {
        p.kill("SIGTERM");
      }
    }
  }, []);

  useEffect(() => {
    if (!keeperPubkey) return;
    let active = true;
    const refresh = async () => {
      try {
        const res = await fetch(rpcUrl, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "getBalance",
            params: [keeperPubkey, { commitment: "confirmed" }],
          }),
        });
        const json = (await res.json()) as { result?: { value?: number } };
        const lamports = json?.result?.value;
        if (active && typeof lamports === "number") {
          setKeeperSol(lamports / 1_000_000_000);
        }
      } catch {
        // Ignore transient RPC errors
      }
    };
    refresh();
    const id = setInterval(refresh, 30_000);
    return () => {
      active = false;
      clearInterval(id);
    };
  }, [keeperPubkey, rpcUrl]);

  useEffect(() => {
    WORKERS.forEach((w) => startWorker(w, false));
    const onSig = () => {
      stopAll();
      exit();
    };
    process.on("SIGINT", onSig);
    process.on("SIGTERM", onSig);
    return () => {
      process.off("SIGINT", onSig);
      process.off("SIGTERM", onSig);
      stopAll();
    };
  }, [startWorker, stopAll, exit]);

  useInput((input, key) => {
    const triggerCopy = (text: string, label: string) => {
      copyToClipboard(text);
      setCopiedNotice(label);
      setTimeout(() => setCopiedNotice(null), 1800);
    };

    if (input === "1") {
      setActiveTab("oracle");
      setScrollOffset(0);
    } else if (input === "2") {
      setActiveTab("lp");
      setScrollOffset(0);
    } else if (input === "3") {
      setActiveTab("indexer");
      setScrollOffset(0);
    } else if (input === "4") {
      setActiveTab("overview");
      setScrollOffset(0);
    } else if (key.tab || key.rightArrow) {
      setActiveTab((t) =>
        t === "oracle" ? "lp" : t === "lp" ? "indexer" : t === "indexer" ? "overview" : "oracle"
      );
      setScrollOffset(0);
    } else if (key.leftArrow) {
      setActiveTab((t) =>
        t === "overview" ? "indexer" : t === "indexer" ? "lp" : t === "lp" ? "oracle" : "overview"
      );
      setScrollOffset(0);
    } else if ((key.upArrow || key.pageUp) && activeTab !== "overview") {
      const logs = states[activeTab].logs;
      const maxOffset = Math.max(0, logs.length - VIEW_LOG_ROWS);
      const step = key.pageUp ? Math.max(5, Math.floor(VIEW_LOG_ROWS / 2)) : 1;
      const nextOffset = Math.min(maxOffset, scrollOffset + step);
      setScrollOffset(nextOffset);
      if (logs.length > 0) triggerCopy(logs.join("\n"), `Copied ${logs.length} lines`);
    } else if ((key.downArrow || key.pageDown) && activeTab !== "overview") {
      const logs = states[activeTab].logs;
      const step = key.pageDown ? Math.max(5, Math.floor(VIEW_LOG_ROWS / 2)) : 1;
      const nextOffset = Math.max(0, scrollOffset - step);
      setScrollOffset(nextOffset);
      if (logs.length > 0) triggerCopy(logs.join("\n"), `Copied ${logs.length} lines`);
    } else if (input === "y" && activeTab !== "overview") {
      const logs = states[activeTab].logs;
      if (logs.length > 0) triggerCopy(logs.join("\n"), `Copied ${logs.length} lines`);
    } else if (input === "r" && activeTab !== "overview") {
      const spec = WORKERS.find((w) => w.id === activeTab);
      if (spec) startWorker(spec, true);
    } else if (input === "c" && activeTab !== "overview") {
      setScrollOffset(0);
      setStates((prev) => ({
        ...prev,
        [activeTab]: { ...prev[activeTab], logs: [] },
      }));
    } else if (input === "q") {
      stopAll();
      exit();
    }
  });

  const tabs: Array<{ id: TabId; label: string; keyHint: string }> = [
    { id: "oracle", label: "TreaOracle", keyHint: "1" },
    { id: "lp", label: "LP Keeper", keyHint: "2" },
    { id: "indexer", label: "Indexer", keyHint: "3" },
    { id: "overview", label: "Overview", keyHint: "4" },
  ];

  const h = React.createElement;
  const statusColor = (st: WorkerState["status"]) =>
    st === "running" ? "green" : st === "starting" ? "yellow" : st === "error" ? "red" : "gray";

  const activeWorker =
    activeTab !== "overview" ? WORKERS.find((w) => w.id === activeTab) : undefined;
  const activeState = activeTab !== "overview" ? states[activeTab] : undefined;

  return h(
    Box,
    { flexDirection: "column", padding: 0, height: process.stdout.rows ? process.stdout.rows - 1 : undefined },
    h(
      Box,
      { justifyContent: "space-between", borderStyle: "single", borderColor: "cyan", paddingX: 1 },
      h(Text, { bold: true, color: "cyan" }, "TREA KEEPER"),
      h(Text, { color: "gray" }, `RPC: ${displayHost}`)
    ),
    h(
      Box,
      { marginTop: 0, gap: 1 },
      ...tabs.map((tab) => {
        const isActive = activeTab === tab.id;
        const workerSt = tab.id !== "overview" ? states[tab.id].status : null;
        return h(
          Box,
          {
            key: tab.id,
            borderStyle: "single",
            borderColor: isActive ? "green" : "gray",
            paddingX: 1,
          },
          h(
            Text,
            { bold: isActive, color: isActive ? "green" : "white" },
            `[${tab.keyHint}] ${tab.label}${workerSt ? ` (${workerSt})` : ""}`
          )
        );
      })
    ),
    activeTab === "overview"
      ? h(
          Box,
          {
            flexDirection: "column",
            flexGrow: 1,
            marginTop: 0,
            borderStyle: "single",
            borderColor: "gray",
            paddingX: 1,
            paddingY: 0,
            gap: 1,
          },
          h(
            Box,
            { flexDirection: "column" },
            h(
              Text,
              null,
              h(Text, { bold: true, color: "cyan" }, "Signer: "),
              h(Text, { color: "white" }, keeperPubkey ?? "unavailable")
            ),
            h(
              Text,
              null,
              h(Text, { bold: true, color: "cyan" }, "SOL Balance: "),
              h(
                Text,
                {
                  color:
                    keeperSol == null
                      ? "gray"
                      : keeperSol >= 0.05
                      ? "green"
                      : keeperSol >= 0.01
                      ? "yellow"
                      : "red",
                },
                keeperSol == null ? "loading..." : `${keeperSol.toFixed(4)} SOL`
              )
            )
          ),
          ...WORKERS.map((spec) => {
            const st = states[spec.id];
            return h(
              Box,
              { key: spec.id, flexDirection: "column" },
              h(
                Text,
                null,
                h(Text, { bold: true }, spec.label),
                " ",
                h(Text, { color: statusColor(st.status) }, `● ${st.status}`),
                " ",
                h(Text, { color: "gray" }, `(pid=${st.pid ?? "-"}, restarts=${st.restarts})`)
              ),
              h(Text, { color: "gray", wrap: "truncate-end" }, `  Last: ${st.lastLine}`)
            );
          })
        )
      : h(
          Box,
          {
            flexDirection: "column",
            flexGrow: 1,
            marginTop: 0,
            borderStyle: "single",
            borderColor: "gray",
            paddingX: 1,
            paddingY: 0,
          },
          h(
            Box,
            { justifyContent: "space-between", marginBottom: 0 },
            h(
              Text,
              { bold: true },
              `${activeWorker?.label ?? ""} `,
              h(
                Text,
                { color: statusColor(activeState?.status ?? "starting") },
                `(${activeState?.status ?? "starting"}, pid=${activeState?.pid ?? "-"})`
              )
            ),
            h(Text, { color: "gray" }, `restarts: ${activeState?.restarts ?? 0}`)
          ),
          ...(activeState && activeState.logs.length > 0
            ? activeState.logs
                .slice(
                  Math.max(0, activeState.logs.length - VIEW_LOG_ROWS - scrollOffset),
                  Math.max(0, activeState.logs.length - scrollOffset)
                )
                .map((line, idx) => h(Text, { key: idx, wrap: "truncate-end" }, line))
            : [h(Text, { key: "empty", color: "gray" }, "Waiting for logs...")])
        ),
    h(
      Box,
      { marginTop: 0, justifyContent: "space-between" },
      h(
        Text,
        { color: "gray" },
        "Keys: [1/2/3] Tab · [↑/↓/PgUp/PgDn] Scroll+Copy · [y] Copy · [r] Restart · [c] Clear · [q] Quit"
      ),
      copiedNotice ? h(Text, { color: "green", bold: true }, copiedNotice) : null
    )
  );
}

render(React.createElement(KeeperApp));
