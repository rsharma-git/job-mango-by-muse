// Instant reopen paint: the last chat thread (and badge counts) are kept
// in localStorage on this device and seeded into the query cache before
// React renders, so opening the space shows real content immediately
// instead of a loading label while the first action round-trips through
// a cold worker. The seeded data is marked stale, so the normal queries
// still refetch on open and replace it with the server's copy; nothing
// here is a source of truth, and a failed parse just means a cold paint.
import type { QueryClient } from "@tanstack/react-query";

const CHAT_KEY = "the-search:chat-cache-v1";
const COUNTS_KEY = "the-search:counts-cache-v1";
const MAX_BYTES = 256_000;

function read(key: string): unknown {
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw || raw.length > MAX_BYTES) return null;
    return JSON.parse(raw) as unknown;
  } catch {
    return null;
  }
}

function write(key: string, value: unknown) {
  try {
    const raw = JSON.stringify(value);
    if (raw.length > MAX_BYTES) {
      window.localStorage.removeItem(key);
      return;
    }
    window.localStorage.setItem(key, raw);
  } catch {
    // Storage unavailable/full — reopen simply paints cold again.
  }
}

type CachedMessage = {
  id: number;
  role: "user" | "assistant";
  content: string;
  createdAt: string;
};

function isMessage(value: unknown): value is CachedMessage {
  if (typeof value !== "object" || value === null) return false;
  const m = value as Record<string, unknown>;
  return (
    typeof m.id === "number" &&
    (m.role === "user" || m.role === "assistant") &&
    typeof m.content === "string" &&
    typeof m.createdAt === "string"
  );
}

export function seedQueryCache(queryClient: QueryClient) {
  const chat = read(CHAT_KEY) as { messages?: unknown } | null;
  if (chat && Array.isArray(chat.messages) && chat.messages.every(isMessage)) {
    // updatedAt 0 = already stale: paints now, refetches on mount.
    queryClient.setQueryData(["chat"], { messages: chat.messages }, { updatedAt: 0 });
  }
  const counts = read(COUNTS_KEY) as
    | { newCount?: unknown; approvedCount?: unknown }
    | null;
  if (
    counts &&
    typeof counts.newCount === "number" &&
    typeof counts.approvedCount === "number"
  ) {
    queryClient.setQueryData(
      ["counts"],
      { newCount: counts.newCount, approvedCount: counts.approvedCount },
      { updatedAt: 0 },
    );
  }
}

export function persistChat(messages: CachedMessage[]) {
  write(CHAT_KEY, { messages });
}

export function persistCounts(counts: { newCount: number; approvedCount: number }) {
  write(COUNTS_KEY, counts);
}
