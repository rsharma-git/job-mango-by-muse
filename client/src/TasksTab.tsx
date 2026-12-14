import { useEffect, useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Play, Plus, Trash2 } from "lucide-react";
import { actionFields } from "@hatch/space-sdk/fields" with { type: "macro" };
import type { Actions } from "../../server/src/actions";
import { api, type ApiResponse } from "./api";
import { ensureSourceDocsRead } from "./sources";
import {
EmptyNote, LoadError, Loading, SectionTitle, fmtDateTime, ghostBtn, inputCls, labelCls, primaryBtn,
} from "./ui";

const FIELDS = actionFields<typeof Actions>();

type Task = ApiResponse<typeof api, "listTasks">["tasks"][number];
type Run = ApiResponse<typeof api, "listTasks">["runs"][number];
type Frequency = Task["frequency"];

const FREQ_LABEL: Record<Frequency, string> = {
  "6h": "Every 6 hours",
  daily: "Daily",
  weekly: "Weekly",
};

function localTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

// The time the picker shows for a daily task: the chosen Daily Run Time
// once Rahul has picked one, otherwise the local time of its existing
// next run, so the picker always reflects when it currently runs.
function effectiveDailyTime(task: Task): string | null {
  if (task.runTime) return task.runTime;
  if (task.nextRunAt) {
    const d = new Date(task.nextRunAt);
    const pad = (n: number) => String(n).padStart(2, "0");
    return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }
  return null;
}

function fmtTimeOfDay(hhmm: string): string {
  const [h = 0, m = 0] = hhmm.split(":").map(Number);
  const suffix = h >= 12 ? "PM" : "AM";
  const hour = h % 12 === 0 ? 12 : h % 12;
  return `${hour}:${String(m).padStart(2, "0")} ${suffix}`;
}

export function TasksTab() {
  const queryClient = useQueryClient();
  const tasks = useQuery({ queryKey: ["tasks"], queryFn: () => api.listTasks({}) });
  const [showAdd, setShowAdd] = useState(false);
  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: ["tasks"] });
    void queryClient.invalidateQueries({ queryKey: ["opportunities"] });
    void queryClient.invalidateQueries({ queryKey: ["counts"] });
    void queryClient.invalidateQueries({ queryKey: ["search-coverage"] });
  };
  const taskList = tasks.data?.tasks ?? [];
  const runs = tasks.data?.runs ?? [];

  return (
    <div className="mx-auto w-full max-w-3xl px-4 py-5">
      <div className="flex flex-wrap items-start gap-3">
        <div className="flex-1">
          <SectionTitle hint="Tasks Jarvis runs for you. Each run matches strictly against your resumes, Goals & Preferences, and Online Presence, and drops only strong matches into New Opportunities. Manage it all from Chat — feedback there becomes a standing directive.">
            Search Agent
          </SectionTitle>
        </div>
        <button type="button" className={ghostBtn} aria-expanded={showAdd}
          onClick={() => setShowAdd((s) => !s)}>
          <Plus size={16} aria-hidden="true" /> Add task
        </button>
      </div>

      <SearchCoverage onChanged={invalidate} />
      {showAdd ? <AddTaskForm onDone={() => { setShowAdd(false); invalidate(); }} /> : null}
      {tasks.isPending ? <Loading label="Loading tasks…" /> : null}
      {tasks.isError ? <LoadError message={tasks.error.message} onRetry={() => void tasks.refetch()} /> : null}
      {tasks.isSuccess && taskList.length === 0 ? (
        <EmptyNote>No tasks yet. Add one and Jarvis will start hunting on schedule.</EmptyNote>
      ) : null}

      <div className="flex flex-col gap-3">
        {taskList.map((task) => (
          <TaskCard key={task.id} task={task}
            runs={runs.filter((r) => r.taskId === task.id).slice(0, 4)}
            onChanged={invalidate}
            onBeforeRun={async () => {
              const coverage = await api.getSearchCoverage({}).catch(() => null);
              if (coverage) await ensureSourceDocsRead(coverage.sourceDocs, { force: true });
            }} />
        ))}
      </div>
      <div className="pb-4" />
    </div>
  );
}

type Coverage = ApiResponse<typeof api, "getSearchCoverage">;

// Plain-English account of where roles are searched: Muse's defaults,
// everything from Goals & Preferences that each run covers, and Rahul's
// own portal list from Documents. Also triggers the one-time read of a
// portal spreadsheet that predates spreadsheet support.
function SearchCoverage({ onChanged }: { onChanged: () => void }) {
  const coverage = useQuery({
    queryKey: ["search-coverage"], queryFn: () => api.getSearchCoverage({}),
  });
  const [showPortals, setShowPortals] = useState(false);
  const [reading, setReading] = useState(false);
  const data: Coverage | undefined = coverage.data;
  const unread = (data?.sourceDocs ?? []).filter((d) => d.needsSourceRead);
  const unreadKey = unread.map((d) => d.id).join(",");

  useEffect(() => {
    if (!unreadKey) return;
    let cancelled = false;
    setReading(true);
    void ensureSourceDocsRead(unread).then((read) => {
      if (cancelled) return;
      setReading(false);
      if (read > 0) {
        void coverage.refetch();
        onChanged();
      }
    });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [unreadKey]);

  if (coverage.isPending) return <Loading label="Loading Search Coverage…" />;
  if (coverage.isError || !data) {
    return (
      <LoadError message={coverage.error?.message ?? "Could not load search coverage."}
        onRetry={() => void coverage.refetch()} />
    );
  }

  const portalHosts = new Set(data.portals.map((p) => p.host)).size;
  const categoryCounts = new Map<string, number>();
  for (const portal of data.portals) {
    for (const category of portal.categories) {
      categoryCounts.set(category, (categoryCounts.get(category) ?? 0) + 1);
    }
  }
  const listLine = (label: string, items: string[]) => items.length ? (
    <p className="text-sm leading-relaxed text-[var(--text)]">
      <span className="font-medium">{label}:</span> {items.join(" · ")}
    </p>
  ) : null;

  return (
    <section aria-label="Where Roles Are Searched"
      className="mb-5 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] px-4 py-4">
      <h3 className="text-base font-semibold text-[var(--text)]">Where Roles Are Searched</h3>
      <div className="mt-2 flex flex-col gap-2">
        <p className="text-sm leading-relaxed text-[var(--text)]">
          <span className="font-medium">Muse&rsquo;s Defaults:</span> every run searches the
          general web, plus the big applicant-tracking boards companies post through —
          Greenhouse, Lever, Ashby, and Workday. It is not a crawl of every site, and there
          is no LinkedIn, Indeed, or Glassdoor API; those only come back when a posting
          there is indexed by web search (or when they are on your own list below).
        </p>
        <p className="text-sm leading-relaxed text-[var(--text)]">
          <span className="font-medium">Everything In Your Goals Counts:</span> each run
          builds {data.queryCount} {data.queryCount === 1 ? "query" : "queries"} carrying
          every target role, with a query for every location and every product function — never just
          the first few titles or places. Postings are then screened against all of
          Goals &amp; Preferences: seniority, work type, role type, companies to avoid,
          visa, salary, must-haves, and deal-breakers.
        </p>
        <p className="text-sm leading-relaxed text-[var(--text)]">
          <span className="font-medium">How Roles Are Matched:</span> against your
          Documents and Goals &amp; Preferences. A posting must pass every hard
          gate — a target title <em>and</em> a Platforms, Search, AI, or
          DevTools product function in substance (or one your profile directly
          evidences), seniority, location and exclusions
          {data.salaryFloor
            ? <>, and your ${data.salaryFloor.toLocaleString("en-US")} salary floor when a range is stated</>
            : null}
          {" "}— and score {data.matchThreshold}+ against your full profile:
          {" "}{data.profile.resumeCount} uploaded {data.profile.resumeCount === 1 ? "resume" : "resumes"}
          {data.profile.hasGeneratedResume ? ", the generated Powerful Resume" : ""}
          {data.profile.supportingCount
            ? <>, {data.profile.supportingCount} supporting {data.profile.supportingCount === 1 ? "document" : "documents"}</>
            : null}
          {" "}and {data.profile.presenceCount} Online Presence {data.profile.presenceCount === 1 ? "link" : "links"},
          plus Goals &amp; Preferences. <strong>Industry does not matter</strong> —
          Platforms, Search, AI, and DevTools remain the same in all domains, so
          the company&rsquo;s sector never rejects a role or lowers its score.
          Runs only add matches to New Opportunities: Jarvis never moves a role
          to Closed. Only you close a role — Rejecting it, or Mark Closed in any
          section with a Closed Reason (Withdrawn, Rejected, Filled, Inactive,
          Or Ghosted). Feedback in Chat becomes a standing directive below and
          shapes every later run.
        </p>
        {data.directives.length ? (
          <div>
            <p className="text-sm font-medium text-[var(--text)]">
              Standing Directives From Chat ({data.directives.length})
            </p>
            <ul className="mt-1 flex list-disc flex-col gap-1 pl-5 text-sm leading-relaxed text-[var(--text)]">
              {data.directives.map((d) => (
                <li key={d.id}>{d.directive}</li>
              ))}
            </ul>
          </div>
        ) : null}
        {listLine("All Target Roles", data.titles)}
        {listLine("All Locations", data.locations)}
        {data.locationExclusions.length
          ? listLine("Excluded Locations", data.locationExclusions) : null}
        {listLine("All Product Functions", [...data.domains, "Platforms", "Search", "AI", "DevTools"].filter((v, i, a) => a.indexOf(v) === i))}
        {data.alternateIndustries.length
          ? listLine("Industries Mentioned (Not A Filter)", data.alternateIndustries) : null}
        {data.titles.length === 0 ? (
          <p className="text-sm text-[var(--dim)]">
            No target roles set yet — add them in Goals &amp; Preferences and they will
            appear here, all of them.
          </p>
        ) : null}

        <p className="text-sm leading-relaxed text-[var(--text)]">
          <span className="font-medium">Your Own Sources:</span>{" "}
          {data.portals.length ? (
            <>
              {data.portals.length} portals ({portalHosts} sites) read from{" "}
              {[...new Set(data.sourceDocs.map((d) => d.name))].join(", ")} in Documents
              are searched on top of the defaults, in batches, every run.
              {categoryCounts.size ? (
                <> Categories on your list:{" "}
                  {[...categoryCounts.entries()]
                    .map(([name, count]) => `${name} (${count})`).join(" · ")}.</>
              ) : null}
              {" "}Portals behind a sign-in wall may return nothing to web search; the
              indexed ones are the ones Muse can reach.
            </>
          ) : (
            <>
              none yet. To widen the search ground, add a list of job portals in the
              Documents tab — an Excel, CSV, or text file uploaded as Other, with a Name
              and URL per row (extra columns like “Non-Profit Role Search” with a Y are
              read as categories), and “Job Boards” in its context. Those portals are then
              searched in addition to the defaults, every run.
            </>
          )}
        </p>
        {reading || unread.length ? (
          <p role="status" className="text-sm text-[var(--accent)]">
            Reading {unread.map((d) => d.name).join(", ")} so its portals join the search…
          </p>
        ) : null}
        {data.portals.length ? (
          <>
            <button type="button" className={ghostBtn} aria-expanded={showPortals}
              onClick={() => setShowPortals((v) => !v)}>
              {showPortals ? "Hide Your Portals" : `Show Your ${data.portals.length} Portals`}
            </button>
            {showPortals ? (
              <ul className="grid gap-x-4 gap-y-1 text-sm sm:grid-cols-2">
                {data.portals.map((portal) => (
                  <li key={`${portal.docName}-${portal.url}`} className="min-w-0">
                    <a href={portal.url} target="_blank" rel="noreferrer"
                      className="text-[var(--accent)] underline">
                      {portal.name}
                    </a>{" "}
                    <span className="text-xs text-[var(--dim)]">
                      {portal.host}
                      {portal.categories.length
                        ? ` · ${portal.categories.join(", ")}` : ""}
                    </span>
                  </li>
                ))}
              </ul>
            ) : null}
          </>
        ) : null}
      </div>
    </section>
  );
}

function AddTaskForm({ onDone }: { onDone: () => void }) {
  const [title, setTitle] = useState("");
  const [instructions, setInstructions] = useState("");
  const [frequency, setFrequency] = useState<Frequency>("daily");
  const [runTime, setRunTime] = useState("09:00");
  const [error, setError] = useState("");
  const create = useMutation({
    mutationFn: () => api.createTask({
      title, instructions, frequency, runTime, runTimezone: localTimeZone(),
    }),
    onSuccess: onDone,
    onError: (e) => setError(e.message),
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!title.trim()) { setError("Give the task a title."); return; }
    if (frequency === "daily" && !/^\d{2}:\d{2}$/.test(runTime)) {
      setError("Pick a Daily Run Time."); return;
    }
    setError("");
    create.mutate();
  };
  return (
    <form onSubmit={submit} className="mb-5 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] px-4 py-4">
      <div className="flex flex-col gap-3">
        <div>
          <label htmlFor="task-title" className={labelCls}>Task Title</label>
          <input {...FIELDS.createTask.title} id="task-title" value={title} onChange={(e) => setTitle(e.target.value)}
            placeholder="e.g. Watch target companies for Staff roles" className={inputCls} />
        </div>
        <div>
          <label htmlFor="task-instructions" className={labelCls}>Instructions For Jarvis</label>
          <textarea {...FIELDS.createTask.instructions} id="task-instructions" rows={3} value={instructions}
            onChange={(e) => setInstructions(e.target.value)}
            placeholder="What to look for, where, and what to skip. Your Goals & Preferences always apply."
            className={`${inputCls} resize-y`} />
        </div>
        <div className="flex flex-wrap gap-3">
          <div className="min-w-40 flex-1">
            <label htmlFor="task-frequency" className={labelCls}>Frequency</label>
            <select id="task-frequency" value={frequency}
              onChange={(e) => setFrequency(e.target.value as Frequency)} className={inputCls}>
              <option value="6h">Every 6 hours</option>
              <option value="daily">Daily</option>
              <option value="weekly">Weekly</option>
            </select>
          </div>
          {frequency === "daily" ? (
            <div className="min-w-40 flex-1">
              <label htmlFor="task-run-time" className={labelCls}>Daily Run Time</label>
              <input {...FIELDS.createTask.runTime} type="time" id="task-run-time"
                aria-label="Daily Run Time"
                value={runTime} onChange={(e) => setRunTime(e.target.value)}
                className={inputCls} />
              <p className="mt-1 text-xs text-[var(--dim)]">
                Runs every day at this time.
              </p>
            </div>
          ) : null}
        </div>
      </div>
      {error ? <p role="alert" className="mt-2 text-sm text-[var(--danger)]">{error}</p> : null}
      <button type="submit" disabled={create.isPending} className={`${primaryBtn} mt-3`}>
        {create.isPending ? "Adding…" : "Add task"}
      </button>
    </form>
  );
}

function TaskCard({ task, runs, onChanged, onBeforeRun }: {
  task: Task; runs: Run[]; onChanged: () => void;
  onBeforeRun: () => Promise<void>;
}) {
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState(task.title);
  const [instructions, setInstructions] = useState(task.instructions);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [runNotice, setRunNotice] = useState("");
  const [error, setError] = useState("");
  const dailyTime = effectiveDailyTime(task);
  const [timeValue, setTimeValue] = useState(dailyTime ?? "09:00");
  // Keep the picker in step with the saved time (e.g. after a save lands
  // or the next run rolls over) without fighting in-progress typing.
  useEffect(() => { setTimeValue(dailyTime ?? "09:00"); }, [dailyTime]);

  const update = useMutation({
    mutationFn: (args: Parameters<typeof api.updateTask>[0]) => api.updateTask(args),
    onSuccess: () => { setEditing(false); onChanged(); },
    onError: (e) => setError(e.message),
  });
  const remove = useMutation({
    mutationFn: () => api.deleteTask({ id: task.id }),
    onSuccess: onChanged,
    onError: (e) => setError(e.message),
  });
  const runNow = useMutation({
    // Read any unread job-portal list first, so this run includes it.
    mutationFn: async () => {
      await onBeforeRun();
      return api.runTaskNow({ id: task.id });
    },
    onSuccess: (res) => {
      setRunNotice(res.summary);
      onChanged();
    },
    onError: (e) => setError(e.message),
  });

  return (
    <article className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] px-4 py-4">
      <div className="flex flex-wrap items-start gap-2">
        <div className="min-w-0 flex-1">
          <h3 className="text-base font-semibold text-[var(--text)]">{task.title}</h3>
          <p className="text-xs text-[var(--dim)]">
            {task.createdBy === "user" ? "Added by you" : "Set up by Jarvis"} ·{" "}
            {task.frequency === "daily" && dailyTime
              ? `Daily at ${fmtTimeOfDay(dailyTime)}`
              : FREQ_LABEL[task.frequency]}
            {task.enabled ? "" : " · Paused"}
          </p>
        </div>
        <span className={`rounded-md px-2 py-1 text-xs font-semibold ${
          task.enabled
            ? "bg-[var(--accent-soft)] text-[var(--accent)]"
            : "bg-[var(--surface-alt)] text-[var(--dim)]"
        }`}>
          {task.enabled ? "Active" : "Paused"}
        </span>
      </div>

      {task.instructions ? (
        <p className="mt-2 text-sm leading-relaxed text-[var(--text)]">{task.instructions}</p>
      ) : null}

      <dl className="mt-3 grid grid-cols-2 gap-2 text-sm">
        <div>
          <dt className="text-xs text-[var(--dim)]">Last Run</dt>
          <dd className="text-[var(--text)]">{task.lastRunAt ? fmtDateTime(task.lastRunAt) : "Not yet"}</dd>
        </div>
        <div>
          <dt className="text-xs text-[var(--dim)]">Next Run</dt>
          <dd className="text-[var(--text)]">
            {task.enabled && task.nextRunAt ? fmtDateTime(task.nextRunAt) : "—"}
          </dd>
        </div>
      </dl>
      {task.lastSummary ? (
        <p className="mt-2 rounded-lg bg-[var(--surface-alt)] px-3 py-2 text-sm text-[var(--text)]">
          {task.lastSummary}
        </p>
      ) : null}
      {runNotice ? <p role="status" className="mt-2 text-sm text-[var(--accent)]">{runNotice}</p> : null}

      <div className="mt-3 flex flex-wrap items-center gap-2">
        <button type="button" className={primaryBtn} disabled={runNow.isPending}
          onClick={() => runNow.mutate()}>
          <Play size={16} aria-hidden="true" />
          {runNow.isPending ? "Searching…" : "Run now"}
        </button>
        <div>
          <label htmlFor={`freq-${task.id}`} className="sr-only">Frequency For {task.title}</label>
          <select id={`freq-${task.id}`} value={task.frequency}
            onChange={(e) => update.mutate({ id: task.id, frequency: e.target.value as Frequency })}
            className="rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-sm text-[var(--text)]">
            <option value="6h">Every 6 hours</option>
            <option value="daily">Daily</option>
            <option value="weekly">Weekly</option>
          </select>
        </div>
        {task.frequency === "daily" ? (
          <div className="flex items-center gap-1.5">
            <label htmlFor={`daily-run-time-${task.id}`}
              className="text-sm text-[var(--dim)]">
              Daily Run Time
            </label>
            <input {...FIELDS.updateTask.runTime} type="time"
              id={`daily-run-time-${task.id}`} value={timeValue}
              aria-label={`Daily Run Time For ${task.title}`}
              onChange={(e) => {
                const value = e.target.value;
                setTimeValue(value);
                if (/^\d{2}:\d{2}$/.test(value) && value !== dailyTime) {
                  setError("");
                  update.mutate({
                    id: task.id, runTime: value, runTimezone: localTimeZone(),
                  });
                }
              }}
              onBlur={() => {
                if (!/^\d{2}:\d{2}$/.test(timeValue)) {
                  setTimeValue(dailyTime ?? "09:00");
                }
              }}
              className="rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-sm text-[var(--text)]" />
          </div>
        ) : null}
        <button type="button" className={ghostBtn}
          onClick={() => update.mutate({ id: task.id, enabled: !task.enabled })}>
          {task.enabled ? "Pause" : "Resume"}
        </button>
        <button type="button" className={ghostBtn} aria-expanded={editing}
          onClick={() => { setTitle(task.title); setInstructions(task.instructions); setEditing((e) => !e); }}>
          Edit
        </button>
        {confirmDelete ? (
          <span className="inline-flex items-center gap-2 text-sm">
            <button type="button" className="font-medium text-[var(--danger)]"
              onClick={() => remove.mutate()}>Yes, delete</button>
            <button type="button" className="text-[var(--dim)]"
              onClick={() => setConfirmDelete(false)}>Keep</button>
          </span>
        ) : (
          <button type="button" className={ghostBtn} onClick={() => setConfirmDelete(true)}>
            <Trash2 size={16} aria-hidden="true" /> Delete
          </button>
        )}
      </div>

      {editing ? (
        <form className="mt-3 flex flex-col gap-3 border-t border-[var(--border)] pt-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (!title.trim()) { setError("Give the task a title."); return; }
            update.mutate({ id: task.id, title, instructions });
          }}>
          <div>
            <label htmlFor={`edit-title-${task.id}`} className={labelCls}>Task Title</label>
            <input {...FIELDS.updateTask.title} id={`edit-title-${task.id}`} value={title}
              onChange={(e) => setTitle(e.target.value)} className={inputCls} />
          </div>
          <div>
            <label htmlFor={`edit-instructions-${task.id}`} className={labelCls}>Instructions</label>
            <textarea {...FIELDS.updateTask.instructions} id={`edit-instructions-${task.id}`} rows={3} value={instructions}
              onChange={(e) => setInstructions(e.target.value)} className={`${inputCls} resize-y`} />
          </div>
          <button type="submit" disabled={update.isPending} className={`${primaryBtn} self-start`}>
            Save task
          </button>
        </form>
      ) : null}

      {runs.length ? (
        <div className="mt-3 border-t border-[var(--border)] pt-3">
          <h4 className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-[var(--dim)]">
            Recent Runs
          </h4>
          <ul className="flex flex-col gap-1 text-sm text-[var(--dim)]">
            {runs.map((r) => (
              <li key={r.id}>
                {fmtDateTime(r.startedAt)} — {r.summary || r.status}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {error ? <p role="alert" className="mt-2 text-sm text-[var(--danger)]">{error}</p> : null}
    </article>
  );
}
