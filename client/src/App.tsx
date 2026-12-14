import { Suspense, lazy, useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { SafeAreaTopScrim } from "@hatch/space-sdk/client";
import {
Briefcase, MessageCircle, FileText, Globe, Search, Target,
} from "lucide-react";
import { api } from "./api";
import { persistCounts } from "./cache";
import { ChatTab } from "./ChatTab";
import { Loading } from "./ui";

// Only Chat (the default tab) loads up front. The other tabs — Documents in
// particular, which pulls in the PDF viewer — load on first visit so opening
// the space never waits on code the first screen does not use.
const GoalsTab = lazy(() =>
  import("./GoalsTab").then((m) => ({ default: m.GoalsTab })));
const DocumentsTab = lazy(() =>
  import("./DocumentsTab").then((m) => ({ default: m.DocumentsTab })));
const OnlinePresenceTab = lazy(() =>
  import("./OnlinePresenceTab").then((m) => ({ default: m.OnlinePresenceTab })));
const OpportunitiesTab = lazy(() =>
  import("./OpportunitiesTab").then((m) => ({ default: m.OpportunitiesTab })));
const TasksTab = lazy(() =>
  import("./TasksTab").then((m) => ({ default: m.TasksTab })));

type TabId = "chat" | "goals" | "documents" | "presence" | "opportunities" | "agent";

// Every tab title stays on one line: full names where they fit (desktop),
// short forms below that. The full name is always the accessible name and
// the heading inside the tab. Every tab gets an equal-width column with
// its icon and label centered, so the titles are evenly spaced at every
// width instead of bunching up around the shorter labels.
const TABS: {
  id: TabId; label: string; shortLabel: string; Icon: typeof MessageCircle;
}[] = [
  { id: "chat", label: "Chat", shortLabel: "Chat", Icon: MessageCircle },
  { id: "goals", label: "Goals & Preferences", shortLabel: "Goals", Icon: Target },
  { id: "documents", label: "Documents", shortLabel: "Docs", Icon: FileText },
  { id: "presence", label: "Online Presence", shortLabel: "Presence", Icon: Globe },
  { id: "opportunities", label: "Opportunities", shortLabel: "Opportunities", Icon: Briefcase },
  { id: "agent", label: "Search Agent", shortLabel: "Agent", Icon: Search },
];

// The tab Rahul was on is retained: leaving the space and coming back —
// minutes or days later, or after a shell reload when background work
// lands — reopens on that same tab, until he chooses another one. Only
// a first-ever open (nothing stored anywhere) starts on Chat.
//
// localStorage alone did not hold on device — the shell webview does not
// reliably keep it between opens, so the tab kept resetting to Chat. The
// server copy (getActiveTab/setActiveTab) is the source of truth;
// localStorage is only an instant-paint cache for the boot shell and the
// first frame. The two reconcile by the time the tab was chosen: the
// newest selection wins, a newer local choice is pushed up (healing a
// save that never landed), and a newer server choice switches the tab
// once, right after open — unless Rahul has already tapped a tab in this
// session, in which case his tap wins and nothing yanks him away.
const TAB_STORAGE_KEY = "the-search:active-tab";

type TabChoice = { tab: TabId; at: number };

function storedTab(): TabChoice | null {
  try {
    const raw = window.localStorage.getItem(TAB_STORAGE_KEY);
    if (!raw) return null;
    // Current shape is { tab, at }; a bare tab id is also accepted
    // (timestamp unknown, so any server copy is newer).
    let tab: unknown = raw;
    let at = 0;
    try {
      const parsed = JSON.parse(raw) as { tab?: unknown; at?: unknown };
      if (parsed && typeof parsed === "object") {
        tab = parsed.tab;
        if (typeof parsed.at === "number" && Number.isFinite(parsed.at)) at = parsed.at;
      }
    } catch {
      // Bare string form.
    }
    return TABS.some((t) => t.id === tab) ? { tab: tab as TabId, at } : null;
  } catch {
    return null;
  }
}

function rememberTab(choice: TabChoice) {
  try {
    window.localStorage.setItem(TAB_STORAGE_KEY, JSON.stringify(choice));
  } catch {
    // Storage unavailable — the server copy still retains the tab.
  }
}

export function App() {
  // First frame from the local cache (matches the boot shell); the
  // server copy reconciles immediately after, below.
  const [initialChoice] = useState<TabChoice | null>(storedTab);
  const [tab, setTab] = useState<TabId>(initialChoice?.tab ?? "chat");
  // The newest choice we know of, and whether Rahul has tapped a tab in
  // this session (his tap outranks any restore still in flight).
  const choiceRef = useRef<TabChoice | null>(initialChoice);
  const tappedRef = useRef(false);
  const reconciledRef = useRef(false);
  // Only the tab actually shown mounts at startup; mounting Chat hidden
  // behind a restored tab just adds work to opening the space. Chat and
  // Goals stay mounted once visited (draft / unsaved edits); the heavier
  // tabs unmount when inactive so their polling, auto-reads, and DOM
  // never run in the background behind another tab.
  const [visited, setVisited] = useState<Set<TabId>>(
    () => new Set<TabId>([tab]));
  // The badge count is not worth competing with first paint: fetch it
  // once the space is up, then refresh it gently. Opening the space
  // should only ever wait on the tab Rahul actually opened.
  const [countsReady, setCountsReady] = useState(false);
  useEffect(() => {
    const t = window.setTimeout(() => setCountsReady(true), 1500);
    return () => window.clearTimeout(t);
  }, []);
  const counts = useQuery({
    queryKey: ["counts"],
    queryFn: () => api.getCounts({}),
    enabled: countsReady,
    staleTime: 60_000,
    refetchInterval: 300_000,
  });
  const newCount = counts.data?.newCount ?? 0;
  useEffect(() => {
    if (counts.isSuccess && !counts.isFetching && counts.data) {
      persistCounts(counts.data);
    }
  }, [counts.data, counts.isSuccess, counts.isFetching]);

  // Restore from the server copy as soon as it lands. This runs once,
  // ahead of the deferred badge count, and only ever moves the tab when
  // the server choice is newer than the local cache and Rahul has not
  // already tapped a tab himself.
  const serverTab = useQuery({
    queryKey: ["active-tab"],
    queryFn: () => api.getActiveTab({}),
    staleTime: Infinity,
    refetchOnWindowFocus: false,
    retry: 1,
  });
  useEffect(() => {
    if (reconciledRef.current || !serverTab.isSuccess) return;
    reconciledRef.current = true;
    const local = choiceRef.current;
    const remote = serverTab.data.tab && serverTab.data.at !== null
      ? { tab: serverTab.data.tab, at: serverTab.data.at }
      : null;
    if (remote && (!local || remote.at > local.at)) {
      choiceRef.current = remote;
      rememberTab(remote);
      if (!tappedRef.current && remote.tab !== tab) {
        setTab(remote.tab);
        setVisited((v) => (v.has(remote.tab) ? v : new Set(v).add(remote.tab)));
      }
    } else if (local && local.at > 0 && (!remote || local.at > remote.at)) {
      // Local choice never reached the server (save interrupted by
      // leaving); push it up so the next open retains it everywhere.
      void api.setActiveTab(local).catch(() => {});
    }
    // Runs once when the server copy arrives; `tab` is read as the
    // first-frame tab on purpose.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [serverTab.isSuccess, serverTab.data]);

  // Re-write the local cache when the view is about to go away (leaving
  // the space, shell reload, backgrounding) with its original timestamp,
  // so a stale tab can never outrank a newer choice made elsewhere.
  useEffect(() => {
    const save = () => {
      if (choiceRef.current) rememberTab(choiceRef.current);
    };
    const onVisibility = () => {
      if (document.visibilityState === "hidden") save();
    };
    window.addEventListener("pagehide", save);
    window.addEventListener("beforeunload", save);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.removeEventListener("pagehide", save);
      window.removeEventListener("beforeunload", save);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, []);

  const select = (id: TabId) => {
    tappedRef.current = true;
    const choice: TabChoice = { tab: id, at: Date.now() };
    choiceRef.current = choice;
    setTab(id);
    rememberTab(choice);
    // Retained on the server right away; if this save is interrupted,
    // the newer local timestamp heals it on the next open.
    void api.setActiveTab(choice).catch(() => {});
    setVisited((v) => (v.has(id) ? v : new Set(v).add(id)));
  };

  return (
    <div className="flex h-dvh flex-col bg-[var(--bg)] text-[var(--text)]">
      <SafeAreaTopScrim backgroundColor="var(--bg)" />
      <header className="border-b border-[var(--border)] bg-[var(--bg)]">
        <nav aria-label="The Search sections" role="tablist"
          className="mx-auto flex w-full max-w-6xl px-1 sm:px-4">
          {TABS.map(({ id, label, shortLabel, Icon }) => {
            const active = tab === id;
            return (
              <button key={id} type="button" role="tab" aria-selected={active}
                aria-label={id === "opportunities" && newCount > 0
                  ? `${label}, ${newCount} new to review`
                  : label}
                onClick={() => select(id)}
                className={`relative flex min-h-14 min-w-0 flex-1 basis-0 flex-col items-center justify-center gap-0.5 px-0.5 py-2 text-center lg:min-h-12 lg:flex-row lg:gap-1.5 lg:px-1 ${
                  active ? "text-[var(--accent)]" : "text-[var(--dim)]"
                }`}>
                <span className="relative shrink-0">
                  <Icon size={20} aria-hidden="true" />
                  {id === "opportunities" && newCount > 0 ? (
                    <span aria-hidden="true"
                      className="absolute -right-2.5 -top-1.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-[var(--danger)] px-1 text-[10px] font-bold text-white">
                      {newCount > 99 ? "99+" : newCount}
                    </span>
                  ) : null}
                </span>
                <span aria-hidden="true"
                  className={`whitespace-nowrap text-[9px] leading-none tracking-[-0.02em] min-[430px]:text-[10px] sm:text-xs lg:text-sm lg:tracking-normal ${active ? "font-semibold" : "font-medium"}`}>
                  <span className="lg:hidden">{shortLabel}</span>
                  <span className="hidden lg:inline">{label}</span>
                </span>
                <span aria-hidden="true"
                  className={`absolute inset-x-2 bottom-0 h-0.5 rounded-full ${active ? "bg-[var(--accent)]" : "bg-transparent"}`} />
              </button>
            );
          })}
        </nav>
      </header>

      <main className="min-h-0 flex-1">
        {visited.has("chat") ? (
          <div className={tab === "chat" ? "h-full" : "hidden"} role="tabpanel" aria-label="Chat">
            <ChatTab />
          </div>
        ) : null}
        {visited.has("goals") ? (
          <div className={tab === "goals" ? "h-full overflow-y-auto" : "hidden"} role="tabpanel" aria-label="Goals and Preferences">
            <Suspense fallback={<div className="mx-auto w-full max-w-3xl px-4"><Loading label="Loading Goals…" /></div>}><GoalsTab /></Suspense>
          </div>
        ) : null}
        {tab === "documents" ? (
          <div className={tab === "documents" ? "h-full overflow-y-auto" : "hidden"} role="tabpanel" aria-label="Documents">
            <Suspense fallback={<div className="mx-auto w-full max-w-3xl px-4"><Loading label="Loading Documents…" /></div>}><DocumentsTab /></Suspense>
          </div>
        ) : null}
        {tab === "presence" ? (
          <div className={tab === "presence" ? "h-full overflow-y-auto" : "hidden"} role="tabpanel" aria-label="Online Presence">
            <Suspense fallback={<div className="mx-auto w-full max-w-3xl px-4"><Loading label="Loading Online Presence…" /></div>}><OnlinePresenceTab /></Suspense>
          </div>
        ) : null}
        {tab === "opportunities" ? (
          <div className={tab === "opportunities" ? "h-full overflow-y-auto" : "hidden"} role="tabpanel" aria-label="Opportunities">
            <Suspense fallback={<div className="mx-auto w-full max-w-3xl px-4"><Loading label="Loading Opportunities…" /></div>}><OpportunitiesTab /></Suspense>
          </div>
        ) : null}
        {tab === "agent" ? (
          <div className={tab === "agent" ? "h-full overflow-y-auto" : "hidden"} role="tabpanel" aria-label="Search Agent">
            <Suspense fallback={<div className="mx-auto w-full max-w-3xl px-4"><Loading label="Loading Search Agent…" /></div>}><TasksTab /></Suspense>
          </div>
        ) : null}
      </main>
    </div>
  );
}
