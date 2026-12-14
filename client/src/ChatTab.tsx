import { useEffect, useLayoutEffect, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowUp } from "lucide-react";
import { actionFields } from "@hatch/space-sdk/fields" with { type: "macro" };
import type { Actions } from "../../server/src/actions";
import { api, type ApiResponse } from "./api";
import { persistChat } from "./cache";
import { Markdown } from "./markdown";
import { LoadError, Loading, fmtDate } from "./ui";

const FIELDS = actionFields<typeof Actions>();

type Message = ApiResponse<typeof api, "listChat">["messages"][number];

const SUGGESTIONS = [
  "Find jobs for me now",
  "Re-screen the roles in New against my profile",
  "What standing directives are shaping my search?",
  "What is the GitHub branch workflow for this app?",
];

export function ChatTab() {
  const queryClient = useQueryClient();
  const chat = useQuery({
    queryKey: ["chat"],
    queryFn: () => api.listChat({}),
    // Every message syncs directly to Jarvis outside the space; poll
    // while a sync is pending so the status flips to "in sync" on its
    // own, and keep a slow poll so updates he posts back into this
    // thread (app changes, GitHub) appear without reopening the space.
    refetchInterval: (query) =>
      (query.state.data?.sync.pendingUserMessages ?? 0) > 0 ? 10_000 : 60_000,
  });
  const [draft, setDraft] = useState("");
  const [pending, setPending] = useState<{ clientId: string; text: string; failed: boolean } | null>(null);
  const [revealing, setRevealing] = useState<{ id: number; chars: number } | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const composerRef = useRef<HTMLTextAreaElement>(null);

  const messages = chat.data?.messages ?? [];

  // Keep the on-device copy current so the next open paints instantly.
  // Only server-confirmed data is persisted (never the seeded cache
  // itself before its refetch lands, which would just rewrite itself).
  useEffect(() => {
    if (chat.isSuccess && !chat.isFetching) persistChat(chat.data.messages);
  }, [chat.data, chat.isSuccess, chat.isFetching]);

  const send = useMutation({
    mutationFn: (args: { text: string; clientId: string }) => api.sendChat(args),
    onSuccess: (res) => {
      queryClient.setQueryData<{ messages: Message[]; sync?: unknown }>(["chat"], (old) => {
        const existing = old?.messages ?? [];
        const ids = new Set(existing.map((m) => m.id));
        const next = [...existing];
        if (!ids.has(res.userMessage.id)) next.push(res.userMessage);
        if (!ids.has(res.assistantMessage.id)) next.push(res.assistantMessage);
        return { ...old, messages: next };
      });
      setPending(null);
      setRevealing({ id: res.assistantMessage.id, chars: 0 });
      void queryClient.invalidateQueries({ queryKey: ["counts"] });
      void queryClient.invalidateQueries({ queryKey: ["goals"] });
      void queryClient.invalidateQueries({ queryKey: ["tasks"] });
      void queryClient.invalidateQueries({ queryKey: ["opportunities"] });
      void queryClient.invalidateQueries({ queryKey: ["search-coverage"] });
      void queryClient.invalidateQueries({ queryKey: ["chat"] });
    },
    onError: () => setPending((p) => (p ? { ...p, failed: true } : p)),
  });

  // Progressive reveal of the newest reply, like the main chat streaming in.
  useEffect(() => {
    if (!revealing) return;
    const msg = messages.find((m) => m.id === revealing.id);
    if (!msg) return;
    if (revealing.chars >= msg.content.length) {
      setRevealing(null);
      return;
    }
    const step = Math.max(6, Math.ceil(msg.content.length / 45));
    const t = setTimeout(
      () => setRevealing((r) => (r ? { ...r, chars: r.chars + step } : r)),
      18,
    );
    return () => clearTimeout(t);
  }, [revealing, messages]);

  // Keep the newest message in view. Layout effect, not passive: the
  // scroll position is set before paint, so opening the space never
  // shows the top of the thread for a frame and then jumps to the
  // bottom — that jump was part of the open-path flash.
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages.length, pending, revealing?.chars]);

  const submit = (text: string) => {
    const trimmed = text.trim();
    if (!trimmed || send.isPending) return;
    const clientId = `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    setPending({ clientId, text: trimmed, failed: false });
    setDraft("");
    if (composerRef.current) composerRef.current.style.height = "auto";
    send.mutate({ text: trimmed, clientId });
  };

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    submit(draft);
  };
  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      submit(draft);
    }
  };

  const clear = useMutation({
    mutationFn: () => api.clearChat({}),
    onSuccess: () => queryClient.setQueryData(["chat"], { messages: [] }),
    onError: () => {},
  });
  const [confirmClear, setConfirmClear] = useState(false);

  let lastDay = "";
  return (
    <div className="flex h-full flex-col">
      <div ref={scrollRef} className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto w-full max-w-3xl px-4 py-5">
          {chat.isPending ? <Loading label="Loading your chat…" /> : null}
          {chat.isError ? (
            <LoadError message={chat.error.message} onRetry={() => void chat.refetch()} />
          ) : null}

          {chat.data?.sync ? (
            <p role="status" className="mb-4 text-center text-xs leading-relaxed text-[var(--dim)]">
              {chat.data.sync.pendingUserMessages > 0
                ? `Syncing directly with Jarvis outside the space · ${chat.data.sync.pendingUserMessages} ${chat.data.sync.pendingUserMessages === 1 ? "message" : "messages"} pending`
                : `Every message here syncs directly to Jarvis outside the space · In sync${chat.data.sync.lastSyncedAt ? ` · Last synced ${fmtDate(chat.data.sync.lastSyncedAt)}` : ""}`}
              {" · "}App and search discussion lives here; feedback becomes a standing directive
              {chat.data.sync.activeDirectives > 0
                ? ` · ${chat.data.sync.activeDirectives} active`
                : ""}
            </p>
          ) : null}

          {chat.isSuccess && messages.length === 0 && !pending ? (
            <div className="pt-10">
              <h2 className="text-2xl font-semibold tracking-tight text-[var(--text)]">
                The hunt starts here, Rahul.
              </h2>
              <p className="mt-2 max-w-xl text-base leading-relaxed text-[var(--dim)]">
                I am Jarvis — the same Jarvis as outside this space. This chat is
                where we talk about The Search and the app itself, and every
                message here syncs directly to me, so you never need to repeat
                anything in the main chat. Manage the whole search here: feedback
                you give becomes a standing directive every future run obeys.
              </p>
              <div className="mt-6 flex flex-col items-start gap-2">
                {SUGGESTIONS.map((s) => (
                  <button key={s} type="button" onClick={() => submit(s)}
                    className="rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3.5 py-2.5 text-left text-sm text-[var(--text)]">
                    {s}
                  </button>
                ))}
              </div>
            </div>
          ) : null}

          <div className="flex flex-col gap-5">
            {messages.map((m) => {
              const day = new Date(m.createdAt).toDateString();
              const showDay = day !== lastDay;
              lastDay = day;
              const content = revealing?.id === m.id
                ? m.content.slice(0, revealing.chars)
                : m.content;
              return (
                <div key={m.id}>
                  {showDay ? (
                    <div className="mb-4 text-center text-xs font-medium text-[var(--dim)]">
                      {fmtDate(m.createdAt).split(" ").slice(0, -1).join(" ") || fmtDate(m.createdAt)}
                    </div>
                  ) : null}
                  {m.role === "user" ? (
                    <div className="flex justify-end">
                      <div className="max-w-[85%] rounded-2xl rounded-br-md bg-[var(--surface-alt)] px-4 py-2.5 text-base leading-relaxed text-[var(--text)] sm:max-w-[75%]">
                        <span className="whitespace-pre-wrap">{m.content}</span>
                      </div>
                    </div>
                  ) : (
                    <div className="max-w-none">
                      <div className="mb-1 text-xs font-semibold tracking-wide text-[var(--accent)]">Jarvis</div>
                      <Markdown text={content} className="text-base text-[var(--text)]" />
                    </div>
                  )}
                </div>
              );
            })}

            {pending ? (
              <>
                <div className="flex justify-end">
                  <div className="max-w-[85%] rounded-2xl rounded-br-md bg-[var(--surface-alt)] px-4 py-2.5 text-base leading-relaxed text-[var(--text)] sm:max-w-[75%]">
                    <span className="whitespace-pre-wrap">{pending.text}</span>
                  </div>
                </div>
                {pending.failed ? (
                  <div className="flex items-center gap-3 text-sm text-[var(--danger)]" role="alert">
                    <span>That did not send.</span>
                    <button type="button" className="font-medium underline"
                      onClick={() => {
                        setPending({ ...pending, failed: false });
                        send.mutate({ text: pending.text, clientId: pending.clientId });
                      }}>
                      Retry
                    </button>
                    <button type="button" className="text-[var(--dim)] underline"
                      onClick={() => setPending(null)}>
                      Discard
                    </button>
                  </div>
                ) : (
                  <div className="flex items-center gap-2" role="status" aria-label="Jarvis is replying">
                    <span className="text-xs font-semibold tracking-wide text-[var(--accent)]">Jarvis</span>
                    <span className="flex gap-1" aria-hidden="true">
                      {[0, 1, 2].map((i) => (
                        <span key={i} className="typing-dot inline-block h-1.5 w-1.5 rounded-full bg-[var(--dim)]"
                          style={{ animationDelay: `${i * 0.18}s` }} />
                      ))}
                    </span>
                  </div>
                )}
              </>
            ) : null}
          </div>

          {messages.length > 0 ? (
            <div className="mt-8 text-center">
              {confirmClear ? (
                <span className="inline-flex items-center gap-3 text-sm">
                  <span className="text-[var(--dim)]">Clear this chat?</span>
                  <button type="button" className="font-medium text-[var(--danger)]"
                    onClick={() => { clear.mutate(); setConfirmClear(false); }}>
                    Yes, clear
                  </button>
                  <button type="button" className="text-[var(--dim)]"
                    onClick={() => setConfirmClear(false)}>
                    Keep it
                  </button>
                </span>
              ) : (
                <button type="button" className="text-xs text-[var(--dim)] underline"
                  onClick={() => setConfirmClear(true)}>
                  Clear chat
                </button>
              )}
            </div>
          ) : null}
        </div>
      </div>

      <form onSubmit={onSubmit} className="border-t border-[var(--border)] bg-[var(--bg)] px-4 pt-3 pb-safe">
        <div className="mx-auto flex w-full max-w-3xl items-end gap-2 pb-3">
          <label htmlFor="chat-composer" className="sr-only">Message Jarvis</label>
          <textarea
            {...FIELDS.sendChat.text}
            id="chat-composer"
            ref={composerRef}
            value={draft}
            onChange={(e) => {
              setDraft(e.target.value);
              e.target.style.height = "auto";
              e.target.style.height = `${Math.min(e.target.scrollHeight, 160)}px`;
            }}
            onKeyDown={onKeyDown}
            rows={1}
            placeholder="Message Jarvis about your search…"
            className="max-h-40 min-h-11 flex-1 resize-none rounded-2xl border border-[var(--border)] bg-[var(--surface)] px-4 py-2.5 text-base text-[var(--text)] placeholder:text-[var(--dim)]/80 focus:border-[var(--accent)] focus:outline-none"
          />
          <button type="submit" aria-label="Send message"
            disabled={!draft.trim() || send.isPending}
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-[var(--accent)] text-[var(--on-accent)] disabled:opacity-40">
            <ArrowUp size={20} aria-hidden="true" />
          </button>
        </div>
      </form>
    </div>
  );
}
