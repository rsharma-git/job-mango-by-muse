import { useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ChevronDown, ExternalLink, Github, Globe, Link2, Linkedin, Plus, RefreshCw, Trash2,
} from "lucide-react";
import { actionFields } from "@hatch/space-sdk/fields" with { type: "macro" };
import type { Actions } from "../../server/src/actions";
import { api, type ApiResponse } from "./api";
import {
  EmptyNote, LoadError, Loading, SectionTitle, fmtDate, ghostBtn, inputCls, labelCls, primaryBtn,
} from "./ui";

const FIELDS = actionFields<typeof Actions>();

type Link = ApiResponse<typeof api, "listOnlinePresence">["links"][number];
type Kind = Link["kind"];

const KINDS: { id: Kind; label: string; Icon: typeof Globe; placeholder: string }[] = [
  { id: "linkedin", label: "LinkedIn", Icon: Linkedin, placeholder: "https://www.linkedin.com/in/your-name" },
  { id: "github", label: "GitHub", Icon: Github, placeholder: "https://github.com/your-username" },
  { id: "portfolio", label: "Portfolio", Icon: Globe, placeholder: "https://your-portfolio.example.com" },
  { id: "other", label: "Other", Icon: Link2, placeholder: "https://…" },
];

const kindMeta = (kind: Kind) =>
  KINDS.find((k) => k.id === kind)
  ?? { id: "other" as Kind, label: "Other", Icon: Link2, placeholder: "https://…" };

function KindPicker({ value, onChange, label }: {
  value: Kind; onChange: (kind: Kind) => void; label: string;
}) {
  return (
    <div className="flex flex-wrap gap-1.5" role="group" aria-label={label}>
      {KINDS.map(({ id, label: kindLabel, Icon }) => (
        <button key={id} type="button" aria-pressed={value === id}
          aria-label={`${label}: ${kindLabel}`}
          onClick={() => onChange(id)}
          className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1.5 text-[13px] font-medium sm:px-3 sm:text-sm ${
            value === id
              ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]"
              : "border-[var(--border)] bg-[var(--surface)] text-[var(--text)]"
          }`}>
          <Icon size={15} aria-hidden="true" className="hidden sm:block" />
          {kindLabel}
        </button>
      ))}
    </div>
  );
}

export function OnlinePresenceTab() {
  const queryClient = useQueryClient();
  const links = useQuery({
    queryKey: ["online-presence"], queryFn: () => api.listOnlinePresence({}),
    // Page reading runs in the background; poll while any link is being
    // read, but give up after a few minutes so a stuck read can never
    // keep the space polling forever. Re-Read Page retries it manually.
    refetchInterval: (query) =>
      (query.state.data?.links ?? []).some(
        (l) => l.fetchStatus.startsWith("Reading this page")
          && Date.now() - new Date(l.updatedAt).getTime() < 3 * 60_000,
      )
        ? 5000
        : false,
  });
  const [kind, setKind] = useState<Kind>("linkedin");
  const [url, setUrl] = useState("");
  const [context, setContext] = useState("");
  const [includeInResume, setIncludeInResume] = useState(true);
  const [includeInSearch, setIncludeInSearch] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: ["online-presence"] });
  };

  const add = useMutation({
    mutationFn: () => api.addOnlinePresence({
      kind, url: url.trim(), context, includeInResume, includeInSearch,
    }),
    onSuccess: (res) => {
      setUrl("");
      setContext("");
      setIncludeInResume(true);
      setIncludeInSearch(true);
      setError("");
      setNotice(`${kindMeta(res.link.kind).label} link added — Jarvis is reading the page now.`);
      invalidate();
    },
    onError: (e) => setError(e.message),
  });

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (!url.trim()) {
      setError("Paste the profile URL first.");
      return;
    }
    setError("");
    setNotice("");
    add.mutate();
  };

  const linkList = links.data?.links ?? [];

  return (
    <div className="mx-auto w-full max-w-3xl px-4 py-5">
      <SectionTitle hint="Add your profiles, then choose per link: use it when building your Powerful Resume, use it when searching for roles, or both.">
        Online Presence
      </SectionTitle>

      <form onSubmit={onSubmit} noValidate
        className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] px-4 py-4">
        <fieldset>
          <legend className="sr-only">Link Type</legend>
          <KindPicker value={kind} onChange={setKind} label="Link Type" />
        </fieldset>
        <div className="mt-3 flex items-start gap-2">
          <div className="min-w-0 flex-1">
            <label htmlFor="presence-url" className="sr-only">Profile URL</label>
            <input {...FIELDS.addOnlinePresence.url} id="presence-url" type="text" inputMode="url"
              autoComplete="off" autoCapitalize="off" spellCheck={false}
              value={url} onChange={(e) => setUrl(e.target.value)}
              placeholder={kindMeta(kind).placeholder}
              className={inputCls} />
          </div>
          <button type="submit" className={`${primaryBtn} shrink-0 py-2.5`} disabled={add.isPending}>
            <Plus size={16} aria-hidden="true" />
            {add.isPending ? "Adding…" : "Add Link"}
          </button>
        </div>
        <div className="mt-3">
          <label htmlFor="presence-context" className={labelCls}>Link Context</label>
          <textarea {...FIELDS.addOnlinePresence.context} id="presence-context" rows={2}
            value={context} onChange={(e) => setContext(e.target.value)}
            placeholder="Optional — e.g. “Most up to date. Emphasize the platform work; the older repos are experiments.”"
            className={`${inputCls} resize-y text-sm`} />
        </div>
        <div className="mt-3 flex flex-wrap gap-x-5 gap-y-2">
          <label className="flex cursor-pointer items-center gap-2 text-sm text-[var(--text)]">
            <input type="checkbox" checked={includeInResume}
              aria-label="Use This Link In Building Resume"
              onChange={(e) => setIncludeInResume(e.target.checked)}
              className="h-4 w-4 accent-[var(--accent)]" />
            Use In Building Resume
          </label>
          <label className="flex cursor-pointer items-center gap-2 text-sm text-[var(--text)]">
            <input type="checkbox" checked={includeInSearch}
              aria-label="Use This Link In Role Search"
              onChange={(e) => setIncludeInSearch(e.target.checked)}
              className="h-4 w-4 accent-[var(--accent)]" />
            Use In Role Search
          </label>
        </div>
        {error ? <p role="alert" className="mt-3 text-sm text-[var(--danger)]">{error}</p> : null}
      </form>

      {notice ? <p role="status" className="mt-3 text-sm text-[var(--text)]">{notice}</p> : null}

      <div className="mt-5">
        {links.isPending ? <Loading label="Loading Online Presence…" /> : null}
        {links.isError ? (
          <LoadError message={links.error.message} onRetry={() => void links.refetch()} />
        ) : null}
        {links.isSuccess && linkList.length === 0 ? (
          <EmptyNote>
            No links yet — LinkedIn is the best first add, then GitHub or a portfolio.
          </EmptyNote>
        ) : null}
        <div className="flex flex-col gap-2.5">
          {linkList.map((link) => (
            <LinkCard key={link.id} link={link} onChanged={invalidate} />
          ))}
        </div>
      </div>
    </div>
  );
}

// One calm summary per link; everything editable lives behind the chevron.
function LinkCard({ link, onChanged }: { link: Link; onChanged: () => void }) {
  const [open, setOpen] = useState(false);
  const [contextDraft, setContextDraft] = useState<string | null>(null);
  const [contextSaved, setContextSaved] = useState(false);
  const [urlDraft, setUrlDraft] = useState<string | null>(null);
  const [kindDraft, setKindDraft] = useState<Kind | null>(null);
  const [textDraft, setTextDraft] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");

  const context = contextDraft ?? link.context;
  const url = urlDraft ?? link.url;
  const kind = kindDraft ?? link.kind;
  const text = textDraft ?? link.extractedText;
  const { label, Icon } = kindMeta(link.kind);
  const reading = link.fetchStatus.startsWith("Reading this page");
  const hasText = link.extractedText.trim().length > 40;

  const summary = reading
    ? "Reading this page…"
    : hasText
      ? `Read${link.lastFetchedAt ? ` · ${fmtDate(link.lastFetchedAt)}` : ""}`
      : "Not read yet — open to paste the profile text";

  const update = useMutation({
    mutationFn: (args: Parameters<typeof api.updateOnlinePresence>[0]) =>
      api.updateOnlinePresence(args),
    onSuccess: (res) => {
      setError("");
      setStatus(res.link.fetchStatus);
      setUrlDraft(null);
      setKindDraft(null);
      setTextDraft(null);
      onChanged();
    },
    onError: (e) => setError(e.message),
  });
  const saveContext = useMutation({
    mutationFn: () => api.updateOnlinePresence({ id: link.id, context }),
    onSuccess: () => {
      setContextDraft(null);
      setContextSaved(true);
      setTimeout(() => setContextSaved(false), 2000);
      onChanged();
    },
    onError: (e) => setError(e.message),
  });
  const refresh = useMutation({
    mutationFn: () => api.refreshOnlinePresence({ id: link.id }),
    onSuccess: (res) => {
      setError("");
      setStatus(res.link.fetchStatus);
      setTextDraft(null);
      onChanged();
    },
    onError: (e) => setError(e.message),
  });
  const remove = useMutation({
    mutationFn: () => api.deleteOnlinePresence({ id: link.id }),
    onSuccess: onChanged,
    onError: (e) => setError(e.message),
  });

  return (
    <div className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] px-4 py-3">
      <div className="flex items-center gap-3">
        <Icon size={20} aria-hidden="true" className="shrink-0 text-[var(--dim)]" />
        <div className="min-w-0 flex-1">
          <p className="text-base font-medium leading-tight text-[var(--text)]">{label}</p>
          <a href={link.url} target="_blank" rel="noreferrer"
            className="flex max-w-full items-center gap-1 text-sm text-[var(--accent)]">
            <span className="truncate underline">{link.url}</span>
            <ExternalLink size={13} aria-hidden="true" className="shrink-0" />
          </a>
        </div>
        <button type="button"
          className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-[var(--dim)]"
          onClick={() => setOpen((o) => !o)}
          aria-expanded={open} aria-label={`${open ? "Close" : "Edit"} ${label} Link`}>
          <ChevronDown size={20} aria-hidden="true"
            className={`transition-transform ${open ? "rotate-180" : ""}`} />
        </button>
      </div>

      <p className="mt-1.5 pl-8 text-xs text-[var(--dim)]" role="status">{summary}</p>
      <div className="mt-2 flex flex-wrap gap-x-5 gap-y-1.5 pl-8">
        <label className="flex cursor-pointer items-center gap-2 text-xs text-[var(--text)]">
          <input type="checkbox" checked={link.includeInResume}
            aria-label={`Use ${label} Link In Building Resume`}
            onChange={(e) => update.mutate({ id: link.id, includeInResume: e.target.checked })}
            className="h-4 w-4 accent-[var(--accent)]" />
          Use In Building Resume
        </label>
        <label className="flex cursor-pointer items-center gap-2 text-xs text-[var(--text)]">
          <input type="checkbox" checked={link.includeInSearch}
            aria-label={`Use ${label} Link In Role Search`}
            onChange={(e) => update.mutate({ id: link.id, includeInSearch: e.target.checked })}
            className="h-4 w-4 accent-[var(--accent)]" />
          Use In Role Search
        </label>
      </div>

      {open ? (
        <div className="mt-4 flex flex-col gap-4 border-t border-[var(--border)] pt-4">
          {status || link.fetchStatus ? (
            <p className="text-sm text-[var(--dim)]">{status || link.fetchStatus}</p>
          ) : null}
          <div>
            <label htmlFor={`presence-context-${link.id}`} className={labelCls}>
              Your Context For This Link
            </label>
            <textarea {...FIELDS.updateOnlinePresence.context} id={`presence-context-${link.id}`}
              rows={2} aria-label={`Your Context For ${label} Link`}
              value={context}
              onChange={(e) => { setContextDraft(e.target.value); setContextSaved(false); }}
              placeholder="What should Jarvis know about this profile? e.g. how current it is, what to emphasize or correct."
              className={`${inputCls} resize-y text-sm`} />
            <div className="mt-2 flex flex-wrap items-center gap-3">
              <button type="button" className={primaryBtn}
                aria-label={`Save Context For ${label} Link`}
                disabled={saveContext.isPending || context === link.context}
                onClick={() => saveContext.mutate()}>
                {saveContext.isPending ? "Saving…" : "Save Context"}
              </button>
              {contextSaved ? (
                <span role="status" className="text-sm text-[var(--accent)]">Saved</span>
              ) : null}
            </div>
          </div>
          <fieldset>
            <legend className={labelCls}>Link Type</legend>
            <KindPicker value={kind} onChange={setKindDraft} label={`Link Type For ${link.url}`} />
          </fieldset>
          <div>
            <label htmlFor={`presence-url-${link.id}`} className={labelCls}>Profile URL</label>
            <input {...FIELDS.updateOnlinePresence.url} id={`presence-url-${link.id}`}
              type="text" inputMode="url" autoComplete="off" autoCapitalize="off" spellCheck={false}
              aria-label={`Profile URL For ${label} Link`}
              value={url} onChange={(e) => setUrlDraft(e.target.value)}
              className={inputCls} />
            <p className="mt-1 text-xs text-[var(--dim)]">
              Saving a new URL re-reads the page.
            </p>
          </div>
          <div>
            <label htmlFor={`presence-text-${link.id}`} className={labelCls}>
              Text Jarvis Reads From This Page
            </label>
            <textarea {...FIELDS.updateOnlinePresence.extractedText}
              id={`presence-text-${link.id}`} rows={6}
              aria-label={`Text Jarvis Reads From ${label} Page`}
              value={text} onChange={(e) => setTextDraft(e.target.value)}
              placeholder="Nothing read yet. Paste your profile text here — headline, about, experience, projects — and Jarvis will use it wherever this link is switched on above: building your resume and/or role search."
              className={`${inputCls} resize-y text-sm`} />
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" className={primaryBtn}
              aria-label={`Save ${label} Link Changes`}
              disabled={update.isPending
                || (url === link.url && kind === link.kind && text === link.extractedText)}
              onClick={() => update.mutate({
                id: link.id,
                ...(kind !== link.kind ? { kind } : {}),
                ...(url !== link.url ? { url: url.trim() } : {}),
                ...(text !== link.extractedText ? { extractedText: text } : {}),
              })}>
              {update.isPending ? "Saving…" : "Save Changes"}
            </button>
            <button type="button" className={ghostBtn}
              aria-label={`Re-Read ${label} Page`}
              disabled={refresh.isPending}
              onClick={() => refresh.mutate()}>
              <RefreshCw size={16} aria-hidden="true" />
              {refresh.isPending ? "Starting…" : "Re-Read Page"}
            </button>
            {confirmDelete ? (
              <span className="inline-flex items-center gap-2 text-sm">
                <button type="button" className="font-medium text-[var(--danger)]"
                  aria-label={`Confirm Delete ${label} Link`}
                  onClick={() => remove.mutate()}>Yes, delete</button>
                <button type="button" className="text-[var(--dim)]"
                  onClick={() => setConfirmDelete(false)}>Keep</button>
              </span>
            ) : (
              <button type="button" className={ghostBtn}
                aria-label={`Delete ${label} Link`}
                onClick={() => setConfirmDelete(true)}>
                <Trash2 size={16} aria-hidden="true" /> Delete
              </button>
            )}
          </div>
        </div>
      ) : null}
      {error ? <p role="alert" className="mt-2 text-sm text-[var(--danger)]">{error}</p> : null}
    </div>
  );
}
