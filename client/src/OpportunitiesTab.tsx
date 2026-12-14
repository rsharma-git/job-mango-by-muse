import { useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, X, ExternalLink, Plus } from "lucide-react";
import { actionFields } from "@hatch/space-sdk/fields" with { type: "macro" };
import type { Actions } from "../../server/src/actions";
import { api, type ApiResponse } from "./api";
import {
EmptyNote, LoadError, Loading, SectionTitle, fmtDate, ghostBtn, inputCls, labelCls, primaryBtn,
} from "./ui";

const FIELDS = actionFields<typeof Actions>();

type Opp = ApiResponse<typeof api, "listOpportunities">["opportunities"][number];
type Status = Opp["status"];

// Rahul's Closed Reasons, in his order. Reject closes as Rejected;
// Mark Closed (available in every section) lets him select any of these.
const CLOSE_REASONS = ["Withdrawn", "Rejected", "Filled", "Inactive", "Ghosted"] as const;
type CloseReason = (typeof CLOSE_REASONS)[number];

export function OpportunitiesTab() {
  const queryClient = useQueryClient();
  const opps = useQuery({ queryKey: ["opportunities"], queryFn: () => api.listOpportunities({}) });
  const [showAdd, setShowAdd] = useState(false);
  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: ["opportunities"] });
    void queryClient.invalidateQueries({ queryKey: ["counts"] });
  };

  const all = opps.data?.opportunities ?? [];
  const by = (s: Status) => all.filter((o) => o.status === s);
  // Pipeline order: New → Application Pending (approved, not yet
  // applied) → Applied (application date tracked) → Possibilities →
  // Closed. Approving asks whether he has applied and routes the role
  // to Applied or Application Pending; nothing approved sits in New.
  const sections: { id: string; title: string; hint: string; items: Opp[]; empty: string }[] = [
    {
      id: "new", title: "New Opportunities",
      hint: "Fresh Finds From Jarvis. Approve The Ones Worth Applying To — You Will Be Asked Whether You Have Applied — Reject The Rest, Or Mark Closed With A Reason.",
      items: by("new"),
      empty: "Nothing new yet. Set your goals, then run the search in the Search Agent tab — or ask Jarvis in Chat to find jobs now.",
    },
    {
      id: "pending", title: "Application Pending",
      hint: "Approved Roles You Have Not Applied To Yet. Mark Applied Once You Submit, So The Date Is Tracked.",
      items: by("approved"),
      empty: "Nothing Pending. When You Approve A Role And Have Not Applied Yet, It Waits Here Until You Mark It Applied.",
    },
    {
      id: "applied", title: "Applied",
      hint: "Roles You Have Applied To, With The Date You Applied. Move To Possibilities When An Interview Starts.",
      items: by("applied"),
      empty: "Nothing Applied Yet. Approve A Role And Say You Have Applied — Or Mark A Pending Role Applied — And It Lands Here With The Date.",
    },
    {
      id: "possibilities", title: "Possibilities",
      hint: "Roles Where You Have An Interview. If One Ends, Mark Closed And Select A Reason.",
      items: by("possibility"),
      empty: "No interviews yet. When an applied role turns into an interview, move it here.",
    },
    {
      id: "closed", title: "Closed",
      hint: "Withdrawn, Rejected, Filled, Inactive, Or Ghosted — Only You Move Roles To Closed.",
      items: by("closed"),
      empty: "Nothing Closed Yet. Roles Only Move Here When You Reject Them Or Mark Them Closed With A Reason.",
    },
  ];

  return (
    <div className="mx-auto w-full max-w-3xl px-4 py-5">
      <div className="flex flex-wrap items-start gap-3">
        <div className="flex-1">
          <SectionTitle>Opportunities</SectionTitle>
        </div>
        <button type="button" className={ghostBtn} aria-expanded={showAdd}
          onClick={() => setShowAdd((s) => !s)}>
          <Plus size={16} aria-hidden="true" /> Add A Role
        </button>
      </div>

      {showAdd ? <AddForm onDone={() => { setShowAdd(false); invalidate(); }} /> : null}
      {opps.isPending ? <Loading label="Loading opportunities…" /> : null}
      {opps.isError ? <LoadError message={opps.error.message} onRetry={() => void opps.refetch()} /> : null}

      {opps.isSuccess ? (
        <nav aria-label="Opportunity Sections" className="mb-2 flex flex-wrap gap-x-4 gap-y-1 text-sm">
          {sections.map((s) => (
            <a key={s.id} href={`#opp-${s.id}`} className="py-1 font-medium text-[var(--accent)]">
              {s.title} ({s.items.length})
            </a>
          ))}
        </nav>
      ) : null}

      {sections.map((section) => (
        <section key={section.id} id={`opp-${section.id}`} className="mt-7 scroll-mt-24">
          <SectionTitle hint={section.hint}>
            {section.title}
            <span className="ml-2 align-middle text-sm font-normal text-[var(--dim)]">
              {section.items.length}
            </span>
          </SectionTitle>
          {section.items.length === 0 ? (
            <EmptyNote>{section.empty}</EmptyNote>
          ) : (
            <div className="flex flex-col gap-3">
              {section.items.map((opp) => (
                <OppCard key={opp.id} opp={opp} onChanged={invalidate} />
              ))}
            </div>
          )}
        </section>
      ))}
      <div className="pb-4" />
    </div>
  );
}

function AddForm({ onDone }: { onDone: () => void }) {
  const [title, setTitle] = useState("");
  const [company, setCompany] = useState("");
  const [location, setLocation] = useState("");
  const [url, setUrl] = useState("");
  const [status, setStatus] = useState<"new" | "approved" | "applied" | "possibility">("new");
  const [error, setError] = useState("");
  const add = useMutation({
    mutationFn: () => api.addOpportunity({ title, company, location, url, notes: "", status }),
    onSuccess: onDone,
    onError: (e) => setError(e.message),
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!title.trim()) { setError("Give the role a title."); return; }
    if (!/^https?:\/\//.test(url.trim())) { setError("Paste the full posting link, starting with https://"); return; }
    setError("");
    add.mutate();
  };
  return (
    <form onSubmit={submit} className="mb-5 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] px-4 py-4">
      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <label htmlFor="add-title" className={labelCls}>Role Title</label>
          <input {...FIELDS.addOpportunity.title} id="add-title" value={title} onChange={(e) => setTitle(e.target.value)}
            placeholder="Senior Product Manager" className={inputCls} />
        </div>
        <div>
          <label htmlFor="add-company" className={labelCls}>Company</label>
          <input {...FIELDS.addOpportunity.company} id="add-company" value={company} onChange={(e) => setCompany(e.target.value)}
            placeholder="Acme" className={inputCls} />
        </div>
        <div>
          <label htmlFor="add-location" className={labelCls}>Location</label>
          <input {...FIELDS.addOpportunity.location} id="add-location" value={location} onChange={(e) => setLocation(e.target.value)}
            placeholder="San Jose, CA · Hybrid" className={inputCls} />
        </div>
        <div>
          <label htmlFor="add-status" className={labelCls}>Section</label>
          <select id="add-status" value={status}
            onChange={(e) => setStatus(e.target.value as typeof status)} className={inputCls}>
            <option value="new">New Opportunities</option>
            <option value="approved">Application Pending</option>
            <option value="applied">Applied</option>
            <option value="possibility">Possibilities (Interviewing)</option>
          </select>
        </div>
        <div className="sm:col-span-2">
          <label htmlFor="add-url" className={labelCls}>Posting Link</label>
          <input {...FIELDS.addOpportunity.url} id="add-url" value={url} onChange={(e) => setUrl(e.target.value)}
            placeholder="https://…" inputMode="url" className={inputCls} />
        </div>
      </div>
      {error ? <p role="alert" className="mt-2 text-sm text-[var(--danger)]">{error}</p> : null}
      <button type="submit" disabled={add.isPending} className={`${primaryBtn} mt-3`}>
        {add.isPending ? "Adding…" : "Add Opportunity"}
      </button>
    </form>
  );
}

function scoreCls(score: number): string {
  if (score >= 70) return "bg-[var(--accent-soft)] text-[var(--accent)]";
  if (score >= 55) return "bg-[var(--warn-soft)] text-[var(--warn)]";
  return "bg-[var(--surface-alt)] text-[var(--dim)]";
}

function OppCard({ opp, onChanged }: { opp: Opp; onChanged: () => void }) {
  const [approving, setApproving] = useState(false);
  const [closing, setClosing] = useState(false);
  const [reason, setReason] = useState<CloseReason>(
    opp.closedReason && (CLOSE_REASONS as readonly string[]).includes(opp.closedReason)
      ? opp.closedReason : "Rejected");
  const [notesOpen, setNotesOpen] = useState(false);
  const [notes, setNotes] = useState(opp.notes);
  const [error, setError] = useState("");

  const update = useMutation({
    mutationFn: (args: Parameters<typeof api.updateOpportunity>[0]) => api.updateOpportunity(args),
    onSuccess: () => { setApproving(false); setClosing(false); onChanged(); },
    onError: (e) => setError(e.message),
  });
  const remove = useMutation({
    mutationFn: () => api.deleteOpportunity({ id: opp.id }),
    onSuccess: onChanged,
    onError: (e) => setError(e.message),
  });
  const move = (status: Status, closedReason?: CloseReason) =>
    update.mutate({ id: opp.id, status, closedReason: closedReason ?? null });
  const toggleClosing = () => {
    if (!closing) {
      setReason(opp.closedReason
        && (CLOSE_REASONS as readonly string[]).includes(opp.closedReason)
        ? opp.closedReason : "Rejected");
    }
    setClosing((c) => !c);
  };
  const markClosedBtn = (
    <button type="button" className={ghostBtn} onClick={toggleClosing}
      aria-expanded={closing}>
      Mark Closed…
    </button>
  );

  return (
    <article className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] px-4 py-3.5">
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <h3 className="text-base font-semibold leading-snug text-[var(--text)]">{opp.title}</h3>
          <p className="mt-0.5 text-sm text-[var(--dim)]">
            {[opp.company, opp.location, opp.salary].filter(Boolean).join(" · ")}
          </p>
        </div>
        {opp.matchScore !== null ? (
          <span className={`shrink-0 rounded-md px-2 py-1 text-xs font-semibold ${scoreCls(opp.matchScore)}`}
            aria-label={`Match score ${opp.matchScore} out of 100`}>
            {opp.matchScore} Match
          </span>
        ) : null}
        {opp.status === "approved" ? (
          <span className="shrink-0 rounded-md bg-[var(--accent)] px-2 py-1 text-xs font-semibold text-[var(--on-accent)]">
            Application Pending
          </span>
        ) : null}
        {opp.status === "closed" && opp.closedReason ? (
          <span className="shrink-0 rounded-md bg-[var(--danger-soft)] px-2 py-1 text-xs font-semibold text-[var(--danger)]">
            {opp.closedReason}
          </span>
        ) : null}
      </div>

      {opp.summary ? <p className="mt-2 text-sm leading-relaxed text-[var(--text)]">{opp.summary}</p> : null}
      {opp.matchReason ? (
        <p className="mt-1.5 text-sm leading-relaxed text-[var(--dim)]">
          <span className="font-medium text-[var(--text)]">Match Note: </span>{opp.matchReason}
        </p>
      ) : null}
      <p className="mt-2 text-xs text-[var(--dim)]">
        Found {fmtDate(opp.foundAt)}{opp.source ? ` · via ${opp.source}` : ""}
        {opp.appliedAt ? ` · Applied ${fmtDate(opp.appliedAt)}` : ""}
      </p>

      <div className="mt-3 flex flex-wrap items-center gap-2">
        <a href={opp.url} target="_blank" rel="noreferrer"
          className="inline-flex min-h-8 items-center gap-1.5 rounded-lg border border-[var(--border)] px-3 py-1.5 text-sm font-medium text-[var(--accent)]">
          View Posting <ExternalLink size={14} aria-hidden="true" />
        </a>

        {opp.status === "new" ? (
          <>
            <button type="button" className={primaryBtn} disabled={update.isPending}
              aria-expanded={approving}
              onClick={() => setApproving((a) => !a)}>
              <Check size={16} aria-hidden="true" /> Approve
            </button>
            <button type="button" className={ghostBtn} disabled={update.isPending}
              onClick={() => move("closed", "Rejected")}>
              <X size={16} aria-hidden="true" /> Reject
            </button>
            {markClosedBtn}
          </>
        ) : null}
        {opp.status === "approved" ? (
          <>
            <button type="button" className={primaryBtn} disabled={update.isPending}
              onClick={() => move("applied")}>
              Mark Applied
            </button>
            <button type="button" className={ghostBtn} disabled={update.isPending}
              onClick={() => move("new")}>
              Back To New
            </button>
            <button type="button" className={ghostBtn} disabled={update.isPending}
              onClick={() => move("closed", "Rejected")}>
              Reject
            </button>
            {markClosedBtn}
            <span className="text-xs text-[var(--dim)]">Approved — Waiting For You To Apply. Mark Applied When You Submit, So The Date Is Tracked.</span>
          </>
        ) : null}
        {opp.status === "applied" ? (
          <>
            <button type="button" className={primaryBtn} disabled={update.isPending}
              onClick={() => move("possibility")}>
              Got An Interview
            </button>
            <button type="button" className={ghostBtn} disabled={update.isPending}
              onClick={() => move("approved")}>
              Back To Application Pending
            </button>
            {markClosedBtn}
          </>
        ) : null}
        {opp.status === "possibility" ? (
          <>
            {markClosedBtn}
            <button type="button" className={ghostBtn} disabled={update.isPending}
              onClick={() => move("applied")}>
              Back To Applied
            </button>
          </>
        ) : null}
        {opp.status === "closed" ? (
          <>
            <button type="button" className={ghostBtn} disabled={update.isPending}
              onClick={() => move("new")}>
              Reopen
            </button>
            <button type="button" className={ghostBtn} onClick={toggleClosing}
              aria-expanded={closing}>
              Change Closed Reason…
            </button>
            <button type="button" className="text-sm text-[var(--dim)] underline"
              onClick={() => remove.mutate()}>
              Delete
            </button>
          </>
        ) : null}
        <button type="button" className="text-sm text-[var(--dim)] underline"
          aria-expanded={notesOpen}
          onClick={() => { setNotes(opp.notes); setNotesOpen((o) => !o); }}>
          {opp.notes ? "Notes" : "Add Note"}
        </button>
      </div>

      {approving && opp.status === "new" ? (
        <div className="mt-3 rounded-lg bg-[var(--surface-alt)] px-3 py-3">
          <p className="text-sm font-medium text-[var(--text)]">
            Have You Applied To This Role?
          </p>
          <p className="mt-0.5 text-sm text-[var(--dim)]">
            Either Way It Leaves New, And Approving Teaches Jarvis What To
            Find More Of. Applied Tracks Your Submission Date; Application
            Pending Waits Until You Apply.
          </p>
          <div className="mt-2.5 flex flex-wrap gap-2">
            <button type="button" className={primaryBtn} disabled={update.isPending}
              onClick={() => move("applied")}>
              Yes, Applied
            </button>
            <button type="button" className={ghostBtn} disabled={update.isPending}
              onClick={() => move("approved")}>
              Not Yet — Application Pending
            </button>
            <button type="button" className={ghostBtn} disabled={update.isPending}
              onClick={() => setApproving(false)}>
              Cancel
            </button>
          </div>
        </div>
      ) : null}

      {closing ? (
        <div className="mt-3 flex flex-wrap items-end gap-2 rounded-lg bg-[var(--surface-alt)] px-3 py-3">
          <div className="min-w-44 flex-1">
            <label htmlFor={`close-reason-${opp.id}`} className={labelCls}>Closed Reason</label>
            <select id={`close-reason-${opp.id}`} value={reason}
              onChange={(e) => setReason(e.target.value as CloseReason)} className={inputCls}>
              {CLOSE_REASONS.map((r) => <option key={r} value={r}>{r}</option>)}
            </select>
          </div>
          <button type="button" className={primaryBtn} disabled={update.isPending}
            onClick={() => move("closed", reason)}>
            {opp.status === "closed" ? "Save Closed Reason" : "Move To Closed"}
          </button>
          <button type="button" className={ghostBtn} onClick={() => setClosing(false)}>Cancel</button>
        </div>
      ) : null}

      {notesOpen ? (
        <div className="mt-3">
          <label htmlFor={`opp-notes-${opp.id}`} className={labelCls}>Notes</label>
          <textarea {...FIELDS.updateOpportunity.notes} id={`opp-notes-${opp.id}`} rows={3} value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="Recruiter name, interview dates, follow-ups…"
            className={`${inputCls} resize-y text-sm`} />
          <button type="button" className={`${primaryBtn} mt-2`}
            disabled={update.isPending || notes === opp.notes}
            onClick={() => update.mutate({ id: opp.id, notes })}>
            Save Note
          </button>
        </div>
      ) : opp.notes ? (
        <p className="mt-2 whitespace-pre-wrap text-sm text-[var(--dim)]">{opp.notes}</p>
      ) : null}

      {error ? <p role="alert" className="mt-2 text-sm text-[var(--danger)]">{error}</p> : null}
    </article>
  );
}
