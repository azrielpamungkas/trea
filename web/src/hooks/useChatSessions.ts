import { useEffect, useRef, useState } from "react";
import { supabase } from "../lib/supabase";
import type { ChatMessage, ChatSession } from "../types";

export function makeWelcomeMsg(): ChatMessage {
  return {
    id: `welcome-${Date.now()}`,
    sender: "treasol",
    text: "Welcome to Trea! I'm your Solana Trading Copilot.\n\nInspect live prices, audit position risk, or prefill hedged perp + Shield orders.",
    timestamp: "Just now",
  };
}

export function hasPersistableChatContent(session: Pick<ChatSession, "title" | "messages">): boolean {
  const hasUserMsg = session.messages.some((m) => m.sender === "user");
  return hasUserMsg || (Boolean(session.title) && session.title !== "New Chat");
}

function makeNewSession(): ChatSession {
  return {
    id: `sess-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    title: "New Chat",
    messages: [makeWelcomeMsg()],
    archived: false,
    updatedAt: new Date().toISOString(),
  };
}

async function upsertSession(walletAddress: string, session: ChatSession) {
  if (!supabase || !walletAddress) return;
  if (!hasPersistableChatContent(session)) return;
  await supabase.from("chat_sessions").upsert({
    id: session.id,
    wallet_address: walletAddress,
    title: session.title,
    messages: session.messages,
    archived: session.archived ?? false,
    created_at: Date.now(),
    updated_at: Date.parse(session.updatedAt) || Date.now(),
  });
}

export function useChatSessions(walletAddress: string) {
  const initialDraftRef = useRef<ChatSession | null>(null);
  if (!initialDraftRef.current) {
    initialDraftRef.current = makeNewSession();
  }
  const persistedIdsRef = useRef<Set<string>>(new Set());

  const [chatSessions, setChatSessions] = useState<ChatSession[]>(() => [initialDraftRef.current!]);
  const [activeSessionId, setActiveSessionId] = useState<string>(() => initialDraftRef.current!.id);
  const [messages, setMessages] = useState<ChatMessage[]>(() => initialDraftRef.current!.messages);

  useEffect(() => {
    let cancelled = false;
    persistedIdsRef.current.clear();

    async function load() {
      if (supabase && walletAddress) {
        const { data, error } = await supabase
          .from("chat_sessions")
          .select("id, title, messages, archived, updated_at")
          .eq("wallet_address", walletAddress)
          .order("updated_at", { ascending: false });

        if (!cancelled && !error && Array.isArray(data) && data.length > 0) {
          const nonEmptyRows = data.filter((row) => {
            const msgs = Array.isArray(row.messages) ? (row.messages as ChatMessage[]) : [];
            return hasPersistableChatContent({ title: String(row.title || "New Chat"), messages: msgs });
          });

          if (nonEmptyRows.length > 0) {
            const loaded: ChatSession[] = nonEmptyRows.map((row) => {
              persistedIdsRef.current.add(row.id);
              return {
                id: row.id,
                title: row.title,
                messages: Array.isArray(row.messages) ? row.messages : [makeWelcomeMsg()],
                archived: Boolean(row.archived),
                updatedAt: new Date(Number(row.updated_at) || Date.now()).toISOString(),
              };
            });
            setChatSessions(loaded);
            const firstActive = loaded.find((s) => !s.archived) || loaded[0];
            setActiveSessionId(firstActive.id);
            setMessages(firstActive.messages);
            return;
          }
        }
      }

      if (cancelled) return;
      const fresh = makeNewSession();
      setChatSessions([fresh]);
      setActiveSessionId(fresh.id);
      setMessages(fresh.messages);
    }

    void load();
    return () => {
      cancelled = true;
    };
  }, [walletAddress]);

  useEffect(() => {
    if (!activeSessionId) return;
    setChatSessions((prev) => {
      const firstUser = messages.find((m) => m.sender === "user");
      let sessionToPersist: ChatSession | null = null;
      const updated = prev.map((s) => {
        if (s.id !== activeSessionId) return s;
        if (s.messages === messages) return s;
        const autoTitle =
          s.title === "New Chat" && firstUser
            ? firstUser.text.slice(0, 32) + (firstUser.text.length > 32 ? "..." : "")
            : s.title;
        const nextSession: ChatSession = {
          ...s,
          title: autoTitle,
          messages,
          updatedAt: new Date().toISOString(),
        };
        if (hasPersistableChatContent(nextSession)) {
          persistedIdsRef.current.add(nextSession.id);
          sessionToPersist = nextSession;
        }
        return nextSession;
      });
      if (sessionToPersist) {
        void upsertSession(walletAddress, sessionToPersist);
      }
      return updated;
    });
  }, [messages, activeSessionId, walletAddress]);

  const handleNewSession = () => {
    const existingEmpty = chatSessions.find(
      (s) => !s.archived && !hasPersistableChatContent(s)
    );
    if (existingEmpty) {
      setActiveSessionId(existingEmpty.id);
      setMessages(existingEmpty.messages);
      return;
    }
    const fresh = makeNewSession();
    setChatSessions((prev) => [fresh, ...prev]);
    setActiveSessionId(fresh.id);
    setMessages(fresh.messages);
  };

  const handleSelectSession = (sessionId: string) => {
    const found = chatSessions.find((s) => s.id === sessionId);
    if (!found) return;
    setActiveSessionId(found.id);
    setMessages(found.messages);
  };

  const handleRenameSession = (sessionId: string, title: string) => {
    setChatSessions((prev) =>
      prev.map((s) => {
        if (s.id !== sessionId) return s;
        const next = { ...s, title, updatedAt: new Date().toISOString() };
        if (hasPersistableChatContent(next)) {
          persistedIdsRef.current.add(next.id);
          void upsertSession(walletAddress, next);
        }
        return next;
      })
    );
  };

  const handleToggleArchiveSession = (sessionId: string) => {
    setChatSessions((prev) =>
      prev.map((s) => {
        if (s.id !== sessionId) return s;
        const next = { ...s, archived: !s.archived, updatedAt: new Date().toISOString() };
        if (persistedIdsRef.current.has(next.id) || hasPersistableChatContent(next)) {
          persistedIdsRef.current.add(next.id);
          void upsertSession(walletAddress, next);
        }
        return next;
      })
    );
  };

  const handleDeleteSession = (sessionId: string) => {
    if (supabase && walletAddress && persistedIdsRef.current.has(sessionId)) {
      persistedIdsRef.current.delete(sessionId);
      void supabase.from("chat_sessions").delete().eq("id", sessionId);
    }
    setChatSessions((prev) => {
      const remaining = prev.filter((s) => s.id !== sessionId);
      const next = remaining.length > 0 ? remaining : [makeNewSession()];
      if (activeSessionId === sessionId) {
        setActiveSessionId(next[0].id);
        setMessages(next[0].messages);
      }
      return next;
    });
  };

  return {
    chatSessions,
    activeSessionId,
    messages,
    setMessages,
    handleNewSession,
    handleSelectSession,
    handleRenameSession,
    handleToggleArchiveSession,
    handleDeleteSession,
  };
}
