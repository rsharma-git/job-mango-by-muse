import { defineAction, z, type ActionsModule, type Ctx } from "@hatch/space-sdk";
import { asc, count, desc, eq } from "drizzle-orm";
import * as schema from "./schema";

type Db = ReturnType<Ctx["db"]>;
type TaskRow = typeof schema.tasks.$inferSelect;
type OppRow = typeof schema.opportunities.$inferSelect;
type Frequency = "6h" | "daily" | "weekly";

// The only reasons a role may sit in Closed, in Rahul's words and order.
// A role gets there only when Rahul rejects it (Rejected) or marks it Closed
// and selects one of these — never automatically.
const CLOSE_REASONS = ["Withdrawn", "Rejected", "Filled", "Inactive", "Ghosted"] as const;
type CloseReason = (typeof CLOSE_REASONS)[number];
const closeReasonSchema = z.enum(CLOSE_REASONS);

function normalizedClosedReason(o: OppRow): CloseReason | null {
  if (o.status !== "closed") return null;
  // Legacy rows closed before the reason list existed ("Passed", or no
  // reason) read as Rejected; the one-time rules action rewrites them.
  return (CLOSE_REASONS as readonly string[]).includes(o.closedReason ?? "")
    ? (o.closedReason as CloseReason)
    : "Rejected";
}

// The tab Rahul was on is retained on the server, not only in
// localStorage: the shell's webview does not reliably keep local storage
// between opens, which is why the tab kept resetting to Chat. The client
// keeps localStorage as an instant-paint cache and reconciles by
// timestamp (newest selection wins), so a failed save heals on next open
// and another device's later choice is respected.
const TAB_IDS = ["chat", "goals", "documents", "presence", "opportunities", "agent"] as const;
type TabId = (typeof TAB_IDS)[number];
const ACTIVE_TAB_KEY = "active_tab_v1";

async function loadActiveTab(db: Db): Promise<{ tab: TabId; at: number } | null> {
  const [row] = await db.select().from(schema.meta)
    .where(eq(schema.meta.key, ACTIVE_TAB_KEY)).limit(1);
  if (!row) return null;
  try {
    const parsed = JSON.parse(row.value) as { tab?: unknown; at?: unknown };
    if ((TAB_IDS as readonly string[]).includes(parsed.tab as string)
      && typeof parsed.at === "number" && Number.isFinite(parsed.at)) {
      return { tab: parsed.tab as TabId, at: parsed.at };
    }
  } catch {
    // Corrupt value reads as never chosen; Chat is the default.
  }
  return null;
}

// Section names Rahul sees. The stored status stays "approved" for a role
// he approved but has not applied to yet; its section is Application
// Pending, between New and Applied.
const SECTION_LABELS: Record<OppRow["status"], string> = {
  new: "New Opportunities",
  approved: "Application Pending",
  applied: "Applied",
  possibility: "Possibilities",
  closed: "Closed",
};

// What approving teaches: roles Rahul approved (Application Pending),
// applied to, or is interviewing for are positive examples, and roles he
// Rejected are negative ones. Future scoring calibrates against them —
// product function and profile evidence, never industry, and never as a
// hard gate that overrides Documents and Goals & Preferences.
function approvalFeedbackText(opps: OppRow[]): string {
  const line = (o: OppRow) =>
    `- ${o.title} @ ${o.company}${o.location ? ` (${o.location})` : ""}`
    + `${o.summary ? `: ${o.summary.slice(0, 180)}` : ""}`;
  const liked = opps
    .filter((o) => o.status === "approved" || o.status === "applied" || o.status === "possibility")
    .slice(0, 12);
  const passed = opps
    .filter((o) => o.status === "closed" && o.closedReason === "Rejected")
    .slice(0, 12);
  if (!liked.length && !passed.length) return "";
  return [
    "Rahul's own decisions so far — calibrate scoring against them (what product function and profile evidence he approved or passed on; company industry is never the lesson, and this never overrides the hard gates, Documents, or Goals & Preferences):",
    liked.length ? `Approved / applied / interviewing (more like these):\n${liked.map(line).join("\n")}` : "",
    passed.length ? `Rejected by Rahul (less like these):\n${passed.map(line).join("\n")}` : "",
  ].filter(Boolean).join("\n");
}

const iso = (d: Date | null | undefined): string | null => (d ? d.toISOString() : null);
const splitList = (s: string): string[] =>
  s.split(/[\n,;]+/).map((x) => x.trim()).filter(Boolean);
const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

// Daily Run Time picker: a daily task can carry a chosen time of day
// ("HH:MM") in Rahul's time zone. The next run is the next occurrence of
// that wall-clock time in that zone, so it stays put across DST changes
// instead of drifting 24 hours after whenever the last run happened.
const RUN_TIME_RE = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const runTimeSchema = z.string().regex(RUN_TIME_RE, "Pick a valid time of day.");

function isValidTimeZone(tz: string): boolean {
  try {
    Intl.DateTimeFormat(undefined, { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

function tzParts(date: Date, tz: string) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: tz, hourCycle: "h23",
    year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit",
  }).formatToParts(date);
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0);
  return {
    year: get("year"), month: get("month"), day: get("day"),
    hour: get("hour"), minute: get("minute"), second: get("second"),
  };
}

function tzOffsetMs(date: Date, tz: string): number {
  const p = tzParts(date, tz);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return asUtc - Math.floor(date.getTime() / 1000) * 1000;
}

function zonedWallTimeToUtc(
  year: number, month: number, day: number, hour: number, minute: number, tz: string,
): Date {
  const guess = Date.UTC(year, month - 1, day, hour, minute);
  // Two passes settle the offset on DST transition days.
  let utc = guess - tzOffsetMs(new Date(guess), tz);
  utc = guess - tzOffsetMs(new Date(utc), tz);
  return new Date(utc);
}

function nextDailyRun(runTime: string, tz: string, from: Date): Date {
  const [hour = 9, minute = 0] = runTime.split(":").map(Number);
  const today = tzParts(from, tz);
  let candidate = zonedWallTimeToUtc(today.year, today.month, today.day, hour, minute, tz);
  if (candidate.getTime() <= from.getTime()) {
    const tomorrow = new Date(Date.UTC(today.year, today.month - 1, today.day + 1));
    candidate = zonedWallTimeToUtc(
      tomorrow.getUTCFullYear(), tomorrow.getUTCMonth() + 1, tomorrow.getUTCDate(),
      hour, minute, tz,
    );
  }
  return candidate;
}

function nextRun(
  freq: Frequency, from = new Date(), runTime = "", runTimezone = "",
): Date {
  if (freq === "daily" && RUN_TIME_RE.test(runTime)
    && runTimezone && isValidTimeZone(runTimezone)) {
    return nextDailyRun(runTime, runTimezone, from);
  }
  const ms = freq === "6h" ? 6 * 3600e3 : freq === "weekly" ? 7 * 24 * 3600e3 : 24 * 3600e3;
  return new Date(from.getTime() + ms);
}

async function ensureSeeded(ctx: Ctx): Promise<void> {
  const db = ctx.db<typeof schema>();
  const [row] = await db.select().from(schema.meta).where(eq(schema.meta.key, "seeded_v1"));
  if (row) return;
  await db.insert(schema.tasks).values({
    title: "Find relevant jobs",
    instructions:
      "Search for roles matching my Documents and Goals & Preferences and add strong matches to New Opportunities with the posting link. Skip companies to avoid and roles already tracked. Industry does not matter: Platforms, Search, AI, and DevTools remain the same in all domains. Do not move any opportunity to Closed; only I close roles, by Rejecting them or Marking Closed with a reason.",
    frequency: "daily",
    enabled: true,
    nextRunAt: nextRun("daily"),
    createdBy: "agent",
  });
  await db.insert(schema.meta).values({ key: "seeded_v1", value: new Date().toISOString() });
}

const WORK_TYPE_OPTIONS = ["Remote", "Hybrid", "On-site"];
const ROLE_TYPE_OPTIONS = ["Contract", "Part-Time", "Full-Time", "Volunteering", "Non-Profit"];

// Multi-select fields: an empty selection means "all of them".
function multiSelectText(value: string, options: string[]): string {
  const selected = splitList(value);
  return selected.length ? selected.join(", ") : `All (${options.join(", ")})`;
}

const emptyGoals = {
  targetRoles: "", seniority: "", locations: "", workTypes: "", roleTypes: "", targetCompanies: "",
  avoidCompanies: "", visaStatus: "", salaryExpectation: "", industries: "",
  mustHaves: "", dealBreakers: "", notes: "",
};

async function loadGoals(db: Db) {
  const [row] = await db.select().from(schema.goals).where(eq(schema.goals.id, 1));
  return row ?? null;
}

function goalsText(g: typeof emptyGoals): string {
  const lines: [string, string][] = [
    ["Target Roles", g.targetRoles], ["Seniority", g.seniority], ["Locations", g.locations],
    ["Work Type", multiSelectText(g.workTypes, WORK_TYPE_OPTIONS)],
    ["Role Type", multiSelectText(g.roleTypes, ROLE_TYPE_OPTIONS)],
    ["Target Companies", g.targetCompanies],
    ["Companies To Avoid", g.avoidCompanies], ["Visa / Work Authorization", g.visaStatus],
    ["Salary Expectation", g.salaryExpectation],
    ["Industries (Context Only — Industry Does Not Matter For Matching)", g.industries],
    ["Must-Haves", g.mustHaves], ["Deal-Breakers", g.dealBreakers], ["Notes", g.notes],
  ];
  const filled = lines.filter(([, v]) => v.trim()).map(([k, v]) => `- ${k}: ${v.trim()}`);
  return filled.length ? filled.join("\n") : "(not set yet)";
}

const goalsShape = z.object({
  targetRoles: z.string(), seniority: z.string(), locations: z.string(), workTypes: z.string(),
  roleTypes: z.string(),
  targetCompanies: z.string(), avoidCompanies: z.string(), visaStatus: z.string(),
  salaryExpectation: z.string(), industries: z.string(), mustHaves: z.string(),
  dealBreakers: z.string(), notes: z.string(), updatedAt: z.string().nullable(),
});

const oppShape = z.object({
  id: z.number(), title: z.string(), company: z.string(), location: z.string(), url: z.string(),
  source: z.string(), salary: z.string(), summary: z.string(), matchScore: z.number().nullable(),
  matchReason: z.string(),
  status: z.enum(["new", "approved", "applied", "possibility", "closed"]),
  closedReason: closeReasonSchema.nullable(), notes: z.string(),
  foundAt: z.string(), appliedAt: z.string().nullable(), updatedAt: z.string(),
});

function oppOut(o: OppRow): z.infer<typeof oppShape> {
  return {
    id: o.id, title: o.title, company: o.company, location: o.location, url: o.url,
    source: o.source, salary: o.salary, summary: o.summary, matchScore: o.matchScore,
    matchReason: o.matchReason, status: o.status,
    closedReason: normalizedClosedReason(o), notes: o.notes,
    foundAt: o.foundAt.toISOString(), appliedAt: iso(o.appliedAt), updatedAt: o.updatedAt.toISOString(),
  };
}

const taskShape = z.object({
  id: z.number(), title: z.string(), instructions: z.string(),
  frequency: z.enum(["6h", "daily", "weekly"]),
  runTime: z.string(), runTimezone: z.string(), enabled: z.boolean(),
  nextRunAt: z.string().nullable(), lastRunAt: z.string().nullable(),
  lastSummary: z.string(), createdBy: z.string(), createdAt: z.string(),
});

function taskOut(t: TaskRow): z.infer<typeof taskShape> {
  return {
    id: t.id, title: t.title, instructions: t.instructions, frequency: t.frequency,
    runTime: t.runTime, runTimezone: t.runTimezone,
    enabled: t.enabled, nextRunAt: iso(t.nextRunAt), lastRunAt: iso(t.lastRunAt),
    lastSummary: t.lastSummary, createdBy: t.createdBy, createdAt: t.createdAt.toISOString(),
  };
}

// The document list stays light: full extracted text is fetched per
// document only when it is opened (getDocumentText), so opening the space
// never ships every resume's full text up front.
const docShape = z.object({
  id: z.number(), kind: z.enum(["resume", "other"]), name: z.string(), mime: z.string(),
  size: z.number(), hasFile: z.boolean(), extractedChars: z.number(),
  context: z.string(), includeInResume: z.boolean(), createdAt: z.string(),
  isSearchSource: z.boolean(), portalCount: z.number(), needsSourceRead: z.boolean(),
});

const chatShape = z.object({
  id: z.number(), role: z.enum(["user", "assistant"]), content: z.string(), createdAt: z.string(),
});

const analysisShape = z.object({
  id: z.number(), documentId: z.number().nullable(), sourceLabel: z.string(),
  overallScore: z.number(), atsScore: z.number(), impactScore: z.number(),
  clarityScore: z.number(), goalFitScore: z.number().nullable(),
  summary: z.string(), strengthsMd: z.string(), improvementsMd: z.string(),
  atsMd: z.string(), goalAlignmentMd: z.string(), missingKeywords: z.array(z.string()),
  priorityFixesMd: z.string(), goalsSnapshot: z.string(), createdAt: z.string(),
});

type AnalysisRow = typeof schema.resumeAnalyses.$inferSelect;

function analysisOut(a: AnalysisRow): z.infer<typeof analysisShape> {
  return {
    id: a.id, documentId: a.documentId, sourceLabel: a.sourceLabel,
    overallScore: a.overallScore, atsScore: a.atsScore, impactScore: a.impactScore,
    clarityScore: a.clarityScore, goalFitScore: a.goalFitScore,
    summary: a.summary, strengthsMd: a.strengthsMd, improvementsMd: a.improvementsMd,
    atsMd: a.atsMd, goalAlignmentMd: a.goalAlignmentMd,
    missingKeywords: a.missingKeywords.split("\n").map((k) => k.trim()).filter(Boolean),
    priorityFixesMd: a.priorityFixesMd, goalsSnapshot: a.goalsSnapshot,
    createdAt: a.createdAt.toISOString(),
  };
}

// Work/Role Type alone (empty = all) do not count as goals worth scoring against.
function hasGoals(g: typeof emptyGoals): boolean {
  return [
    g.targetRoles, g.seniority, g.locations, g.targetCompanies, g.avoidCompanies,
    g.visaStatus, g.salaryExpectation, g.industries, g.mustHaves, g.dealBreakers, g.notes,
  ].some((v) => v.trim().length > 0);
}

// ------------------------------------------------------------ online presence

type PresenceKind = "linkedin" | "github" | "portfolio" | "other";
type PresenceRow = typeof schema.onlinePresence.$inferSelect;

const PRESENCE_LABELS: Record<PresenceKind, string> = {
  linkedin: "LinkedIn", github: "GitHub", portfolio: "Portfolio", other: "Other",
};

const presenceShape = z.object({
  id: z.number(),
  kind: z.enum(["linkedin", "github", "portfolio", "other"]),
  url: z.string(), context: z.string(), extractedText: z.string(),
  fetchStatus: z.string(), includeInResume: z.boolean(), includeInSearch: z.boolean(),
  lastFetchedAt: z.string().nullable(), createdAt: z.string(), updatedAt: z.string(),
});

function presenceOut(p: PresenceRow): z.infer<typeof presenceShape> {
  return {
    id: p.id, kind: p.kind, url: p.url, context: p.context,
    extractedText: p.extractedText, fetchStatus: p.fetchStatus,
    includeInResume: p.includeInResume, includeInSearch: p.includeInSearch,
    lastFetchedAt: iso(p.lastFetchedAt),
    createdAt: p.createdAt.toISOString(), updatedAt: p.updatedAt.toISOString(),
  };
}

function isPrivateHost(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (h === "localhost" || h.endsWith(".local") || h.endsWith(".internal")) return true;
  if (h === "::1" || h.startsWith("fe80:") || h.startsWith("fc") || h.startsWith("fd")) return true;
  const m = h.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!m) return false;
  const [a = 0, b = 0] = m.slice(1).map(Number);
  return a === 10 || a === 127 || a === 0
    || (a === 172 && b >= 16 && b <= 31)
    || (a === 192 && b === 168)
    || (a === 169 && b === 254);
}

function normalizePresenceUrl(raw: string): string {
  const trimmed = raw.trim();
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  let url: URL;
  try {
    url = new URL(withScheme);
  } catch {
    throw new Error("That does not look like a valid URL. Paste the full profile link, e.g. https://www.linkedin.com/in/your-name");
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new Error("Only http and https links can be added.");
  }
  if (url.username || url.password) throw new Error("Remove the username/password from that link and try again.");
  if (!url.hostname.includes(".") || isPrivateHost(url.hostname)) {
    throw new Error("That link does not point to a public website.");
  }
  url.hash = "";
  return url.toString();
}

// Reading a profile page needs the agent loop (opening the page, following
// what is actually there), so it runs as a background task that saves its
// findings back through saveOnlinePresenceText. Direct fetch from an action
// cannot reach the public web in this runtime (verified in the sandbox).
async function startPresenceRead(ctx: Ctx, row: PresenceRow): Promise<PresenceRow> {
  const db = ctx.db<typeof schema>();
  const readingStatus =
    "Reading this page — Jarvis will fill in what he finds here in a minute or so.";
  const [marked] = await db.update(schema.onlinePresence).set({
    fetchStatus: readingStatus, updatedAt: new Date(),
  }).where(eq(schema.onlinePresence.id, row.id)).returning();
  const current = marked ?? row;

  const label = PRESENCE_LABELS[row.kind];
  const focus = row.kind === "github"
    ? "the profile name, bio, company, location, pinned and notable public repositories with their languages and descriptions, and the main languages/skills they show"
    : row.kind === "linkedin"
      ? "the name, headline, location, about section, current and past roles with dates, education, and listed skills — whatever is publicly visible without signing in"
      : row.kind === "portfolio"
        ? "who this is, their role/headline, projects and case studies, skills and tools, and any outcomes or metrics stated"
        : "who this is and the experience, projects, skills, and proof points relevant to a job search";
  const spawned = await ctx.agent.spawnTask(
    [
      `Read Rahul's ${label} page for his job-search space and save what you find.`,
      `URL: ${row.url}`,
      `Open that exact page and extract, in plain structured text (headings and short lines, at most about 6000 characters): ${focus}.`,
      `Rules: only facts actually visible on that page — never invent or fill in from other sources or general knowledge. If the page is behind a sign-in/auth wall (common for LinkedIn), do not sign in; save whatever is publicly visible (name/headline if shown), otherwise save empty extractedText, and say so plainly in fetchStatus. Do not follow links to other people's profiles; a project or repository page linked from this profile may be opened only if needed to describe it accurately.`,
      `Then call the saveOnlinePresenceText action with id=${row.id}, url exactly "${row.url}", extractedText set to the extracted text (or "" if nothing could be read), and fetchStatus set to one short user-facing sentence: either how much you read (e.g. "Read the profile: headline, 3 roles, and skills.") or why you could not read it and that Rahul can paste the profile text himself in the Online Presence tab.`,
    ].join("\n"),
    {
      expectsAction: "saveOnlinePresenceText",
      dedupeKey: `online-presence-${row.id}-${row.url}`,
    },
  ).catch(() => null);

  if (!spawned?.ok) {
    const [failed] = await db.update(schema.onlinePresence).set({
      fetchStatus:
        "Saved, but Jarvis could not start reading this page just now. The link still goes on your resume — tap Re-Read Page to try again, or paste the profile text below.",
      updatedAt: new Date(),
    }).where(eq(schema.onlinePresence.id, row.id)).returning();
    return failed ?? current;
  }
  return current;
}

async function loadPresence(db: Db): Promise<PresenceRow[]> {
  return db.select().from(schema.onlinePresence).orderBy(asc(schema.onlinePresence.id));
}

// Links switched on for the given use ("resume" = building the Powerful
// Resume / analyzing it, "search" = searching for and scoring roles —
// two separate per-link checkboxes), with whatever Jarvis could read,
// formatted for prompts.
function presencePromptText(
  rows: PresenceRow[], budget: number, use: "resume" | "search",
): string {
  const included = rows.filter(
    (p) => (use === "resume" ? p.includeInResume : p.includeInSearch));
  if (!included.length) return "";
  const parts: string[] = [];
  let remaining = budget;
  for (const p of included) {
    const head = `### ${PRESENCE_LABELS[p.kind]}: ${p.url}`
      + (p.context.trim() ? `\nRahul's context for this link: ${p.context.trim()}` : "");
    const slice = p.extractedText.slice(0, Math.max(0, remaining));
    remaining -= slice.length;
    parts.push(slice.trim() ? `${head}\n${slice}` : head);
  }
  return parts.join("\n\n");
}

// ------------------------------------------- chat directives & match profile
//
// Feedback Rahul gives in the in-space chat is stored as a directive and
// fed into every later search run and chat reply. That is the difference
// between Jarvis acknowledging "these roles do not match my profile" and
// the search actually changing: the directive is durable, ordered (latest
// wins on conflict), and visible in the Search Agent tab.

type DirectiveRow = typeof schema.chatDirectives.$inferSelect;

async function loadDirectives(db: Db): Promise<DirectiveRow[]> {
  return db.select().from(schema.chatDirectives)
    .where(eq(schema.chatDirectives.status, "active"))
    .orderBy(asc(schema.chatDirectives.id));
}

function directivesText(rows: DirectiveRow[]): string {
  if (!rows.length) return "";
  return rows.map((d) => `- [${d.category}] ${d.directive}`).join("\n");
}

async function saveDirectives(
  db: Db,
  items: { category: string; directive: string }[],
  sourceMessageId: number | null,
): Promise<number> {
  const existing = await loadDirectives(db);
  const seen = new Set(existing.map((d) => norm(d.directive)));
  let saved = 0;
  for (const item of items) {
    const directive = item.directive.trim().slice(0, 600);
    if (directive.length < 8 || seen.has(norm(directive))) continue;
    seen.add(norm(directive));
    await db.insert(schema.chatDirectives).values({
      sourceMessageId,
      category: item.category.trim().slice(0, 40) || "matching",
      directive,
      status: "active",
    });
    saved += 1;
  }
  return saved;
}

// Main-agent sync checkpoint: how far the Jarvis outside this space has
// read the in-space chat. Every message Rahul sends here is handed to the
// main agent directly (sendChat spawns the sync immediately, not only for
// actionable messages); the scheduled chat-sync review is just a backstop
// for anything that handoff missed. Anything after throughId is pending
// sync; the Chat tab shows that state honestly. This chat is the home for
// all discussion about The Search and the app itself — app-change and
// GitHub requests made here are synced the same way and acted on outside,
// with the outcome posted back into this thread (postChatUpdate).
const CHAT_SYNC_KEY = "chat_sync_v1";
const APP_CHAT_IMPORT_KEY = "app_chat_import_v1";

// Rahul's GitHub setup for this app, stated in the main chat and brought
// into this chat so requests here are handled with it in mind.
const GITHUB_WORKFLOW_TEXT =
  "GitHub: only The Search space/app code goes to the repo rsharma-git/job-mango-by-muse. Both branches exist — develop and main. All changes land on develop first; main is synced only when Rahul says so and is kept ready for externalizing. Nothing is deployed anywhere.";

type ChatSyncState = { throughId: number; syncedAt: string | null; summary: string };

async function loadChatSync(db: Db): Promise<ChatSyncState> {
  const [row] = await db.select().from(schema.meta)
    .where(eq(schema.meta.key, CHAT_SYNC_KEY)).limit(1);
  if (!row) return { throughId: 0, syncedAt: null, summary: "" };
  try {
    const parsed = JSON.parse(row.value) as Partial<ChatSyncState>;
    return {
      throughId: typeof parsed.throughId === "number" ? parsed.throughId : 0,
      syncedAt: typeof parsed.syncedAt === "string" ? parsed.syncedAt : null,
      summary: typeof parsed.summary === "string" ? parsed.summary : "",
    };
  } catch {
    return { throughId: 0, syncedAt: null, summary: "" };
  }
}

async function saveChatSync(db: Db, state: ChatSyncState): Promise<void> {
  const value = JSON.stringify(state);
  const [row] = await db.select().from(schema.meta)
    .where(eq(schema.meta.key, CHAT_SYNC_KEY)).limit(1);
  if (row) {
    await db.update(schema.meta).set({ value }).where(eq(schema.meta.key, CHAT_SYNC_KEY));
  } else {
    await db.insert(schema.meta).values({ key: CHAT_SYNC_KEY, value });
  }
}

// The candidate profile every match is judged against: Rahul's uploaded
// resumes first (not only a generated Powerful Resume — search must work
// before one exists), then supporting documents he included, the active
// generated resume if any, and the Online Presence links switched on for
// role search. Excerpts are bounded so screening prompts stay fast.
type MatchProfile = {
  text: string;
  resumeCount: number;
  supportingCount: number;
  presenceCount: number;
  hasGeneratedResume: boolean;
};

async function buildMatchProfile(
  db: Db, scale: "full" | "compact" = "full",
): Promise<MatchProfile> {
  // Compact is for per-batch screening prompts: same sources, tighter
  // excerpts, so parallel batches finish instead of timing out.
  const resumeChars = scale === "compact" ? 1400 : 2200;
  const supportingChars = scale === "compact" ? 600 : 1100;
  const presenceChars = scale === "compact" ? 2600 : 4500;
  const docs = await db.select().from(schema.documents).orderBy(asc(schema.documents.id));
  const readable = (d: DocRow) =>
    d.extractedText.trim().length > 40 || d.context.trim().length > 10;
  const resumes = docs
    .filter((d) => d.kind === "resume" && readable(d))
    .sort((a, b) => Number(b.includeInResume) - Number(a.includeInResume) || a.id - b.id);
  const supporting = docs
    .filter((d) => d.kind === "other" && d.includeInResume
      && !isSearchSourceDoc(d) && readable(d))
    .slice(0, 4);
  const [activeResume] = await db.select().from(schema.resumes)
    .where(eq(schema.resumes.isActive, true)).limit(1);
  const presenceRows = await loadPresence(db);
  const presenceText = presencePromptText(presenceRows, presenceChars, "search");
  const presenceCount = presenceRows.filter((p) => p.includeInSearch).length;

  const parts: string[] = [];
  for (const d of resumes) {
    parts.push(
      `### Uploaded Resume: ${d.name}`
      + (d.context.trim() ? `\nRahul's context: ${d.context.trim().slice(0, 400)}` : "")
      + `\n${d.extractedText.slice(0, resumeChars)}`,
    );
  }
  if (activeResume) {
    parts.push(
      `### Generated Powerful Resume: ${activeResume.title}\n${activeResume.contentMd.slice(0, resumeChars)}`,
    );
  }
  for (const d of supporting) {
    parts.push(
      `### Supporting Document: ${d.name}`
      + (d.context.trim() ? `\nRahul's context: ${d.context.trim().slice(0, 400)}` : "")
      + (d.extractedText.trim() ? `\n${d.extractedText.slice(0, supportingChars)}` : ""),
    );
  }
  if (presenceText) {
    parts.push(`### Online Presence (switched on for role search)\n${presenceText}`);
  }
  return {
    text: parts.join("\n\n"),
    resumeCount: resumes.length,
    supportingCount: supporting.length,
    presenceCount,
    hasGeneratedResume: Boolean(activeResume),
  };
}

function profileSourceNote(p: MatchProfile): string {
  const bits: string[] = [];
  if (p.resumeCount) bits.push(`${p.resumeCount} uploaded ${p.resumeCount === 1 ? "resume" : "resumes"}`);
  if (p.hasGeneratedResume) bits.push("the generated Powerful Resume");
  if (p.supportingCount) bits.push(`${p.supportingCount} supporting ${p.supportingCount === 1 ? "document" : "documents"}`);
  if (p.presenceCount) bits.push(`${p.presenceCount} Online Presence ${p.presenceCount === 1 ? "link" : "links"}`);
  return bits.length
    ? `Matched against Goals & Preferences plus ${bits.join(", ")}.`
    : "Matched against Goals & Preferences only — add resumes in Documents and links in Online Presence to strengthen matching.";
}

// Salary floor: Salary Expectation first, then an explicit floor stated in
// Notes ("want to remain above $1,50,000" — Indian digit grouping included).
// A stated range whose top is below the floor is a hard reject in code,
// not a prompt suggestion.
function parseMoney(raw: string, kSuffix: string | undefined): number {
  const value = Number(raw.replace(/,/g, ""));
  if (!Number.isFinite(value)) return 0;
  return kSuffix ? value * 1000 : value;
}

function salaryFloor(goals: typeof emptyGoals): number | null {
  const fromField = [...goals.salaryExpectation.matchAll(/\$\s?([\d,]+(?:\.\d+)?)\s*([kK])?/g)]
    .map((m) => parseMoney(m[1] ?? "", m[2]))
    .filter((v) => v >= 30_000);
  if (fromField.length) return Math.min(...fromField);
  const noteMatch = goals.notes.match(
    /(?:above|at least|minimum|floor|no less than)[^.]{0,60}?\$\s?([\d,]+(?:\.\d+)?)\s*([kK])?/i,
  );
  if (noteMatch) {
    const value = parseMoney(noteMatch[1] ?? "", noteMatch[2]);
    if (value >= 30_000) return value;
  }
  return null;
}

function postingSalaryTop(salary: string | null): number | null {
  if (!salary) return null;
  const hourly = /\/(?:hr|hour)\b|per hour/i.test(salary);
  const values = [...salary.matchAll(/\$\s?([\d,]+(?:\.\d+)?)\s*([kK])?/g)]
    .map((m) => {
      const v = parseMoney(m[1] ?? "", m[2]);
      return hourly && v > 0 && v < 1000 ? v * 2080 : v;
    })
    .filter((v) => v >= 30_000);
  return values.length ? Math.max(...values) : null;
}

function passesSalaryFloor(salary: string | null, floor: number | null): boolean {
  if (!floor) return true;
  const top = postingSalaryTop(salary);
  return top === null || top >= floor;
}

// ------------------------------------------------- search sources & goals
//
// Where roles are searched, by default: (1) the general web, with queries
// built from every target role and every location in Goals & Preferences;
// (2) the big applicant-tracking boards below, via site: searches. On top
// of that, any list of job portals Rahul adds in Documents (Excel, CSV, or
// text with a Name and URL per row) is read and each portal is searched
// the same way, in batches, so his curated sources widen the ground.
// Portals behind a sign-in wall may return nothing to a web search; the
// ones that are indexed are the ones that can be reached this way.

const DEFAULT_ATS_HOSTS = [
  "greenhouse.io", "lever.co", "ashbyhq.com", "myworkdayjobs.com",
];

type DocRow = typeof schema.documents.$inferSelect;

type Portal = {
  name: string; url: string; host: string; categories: string[]; docName: string;
};

const SOURCE_DOC_RE =
  /job\s*boards?|job\s*portals?|search\s*sources?|job\s*sources?|grounding|portals?\b/i;
const SPREADSHEET_RE = /\.(xlsx|xlsm|csv)$/i;

function countUrls(text: string): number {
  return (text.match(/https?:\/\/[^\s"'<>]+/gi) ?? []).length;
}

function isSpreadsheetDoc(d: DocRow): boolean {
  return SPREADSHEET_RE.test(d.name)
    || d.mime.includes("spreadsheetml") || d.mime === "text/csv";
}

// A document counts as a search-source list when Rahul labelled it as one
// (name or context), when it is a spreadsheet/CSV full of links, or when
// most of its lines are plainly portal rows (a name and a URL). A prose
// document that merely cites links is not a source list.
function isSearchSourceDoc(d: DocRow): boolean {
  if (d.kind !== "other") return false;
  if (SOURCE_DOC_RE.test(`${d.name} ${d.context}`)) return true;
  if (isSpreadsheetDoc(d)) return countUrls(d.extractedText) >= 3;
  const lines = d.extractedText.split(/\r?\n/).filter((l) => l.trim());
  const portalRows = lines.filter((line) => {
    const url = line.match(/https?:\/\/[^\s"'<>]+/i)?.[0];
    return Boolean(url) && line.trim().length < 160
      && (line.includes("\t") || (url?.length ?? 0) / line.trim().length > 0.35);
  });
  return portalRows.length >= 8 && portalRows.length / Math.max(1, lines.length) > 0.5;
}

// A source spreadsheet uploaded before spreadsheets could be read has no
// extracted text yet; the client re-reads the stored file and saves the
// text back (see sources.ts), after which scheduled runs use it too.
function needsSourceRead(d: DocRow): boolean {
  return isSearchSourceDoc(d) && Boolean(d.blobKey)
    && d.extractedText.trim().length < 40 && isSpreadsheetDoc(d);
}

function portalHost(rawUrl: string): string | null {
  try {
    const url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(rawUrl) ? rawUrl : `https://${rawUrl}`);
    const host = url.hostname.toLowerCase().replace(/^www\./, "");
    if (!host.includes(".") || isPrivateHost(host)) return null;
    return host;
  } catch {
    return null;
  }
}

// Reads portal rows out of a source document's extracted text. Spreadsheet
// extraction keeps one row per line, tab-separated, with the header row
// first — so a "Y" under e.g. "Non-Profit Role Search" becomes that
// portal's category. Plain URL lists work too.
function parsePortals(docs: DocRow[]): Portal[] {
  const portals: Portal[] = [];
  const seen = new Set<string>();
  for (const doc of docs.filter(isSearchSourceDoc)) {
    const lines = doc.extractedText.split(/\r?\n/);
    let header: string[] = [];
    for (const line of lines) {
      const cells = (line.includes("\t") ? line.split("\t") : line.split(","))
        .map((c) => c.trim());
      if (!header.length && cells.some((c) => /^url$/i.test(c))
        && cells.some((c) => /name|portal|board|site/i.test(c))) {
        header = cells;
        continue;
      }
      const urlMatch = line.match(/https?:\/\/[^\s"'<>\t,]+/i);
      const bareMatch = urlMatch ? null
        : line.match(/\b(?:[a-z0-9-]+\.)+(?:com|io|org|net|co|ai|app|jobs|careers|fyi)\b(?:\/[^\s"'<>\t,]*)?/i);
      const rawUrl = (urlMatch?.[0] ?? bareMatch?.[0] ?? "").replace(/[).]+$/, "");
      if (!rawUrl) continue;
      const host = portalHost(rawUrl);
      if (!host) continue;
      const url = /^[a-z][a-z0-9+.-]*:\/\//i.test(rawUrl) ? rawUrl : `https://${rawUrl}`;
      const key = url.replace(/\/+$/, "").toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      const urlCell = cells.findIndex((c) => c.includes(rawUrl) || rawUrl.includes(c) && c.length > 3);
      const name = cells.find((c, i) => i !== urlCell && c.length > 1 && !/^(y|yes|x)$/i.test(c))
        ?? host;
      const categories = header.length
        ? cells.flatMap((c, i) => (/^(y|yes|x)$/i.test(c) && header[i] ? [header[i]] : []))
        : [];
      portals.push({ name: name.slice(0, 80), url, host, categories, docName: doc.name });
    }
  }
  return portals;
}

function dedupeList(items: string[]): string[] {
  const seen = new Set<string>();
  return items.filter((item) => {
    const key = norm(item);
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

// "Product Owner or Technical Product Owner, Product Manager" -> each title.
// Everything Rahul entered is kept; nothing is truncated to the first few.
function splitOrList(s: string): string[] {
  return dedupeList(
    s.split(/[\n,;]+/)
      .flatMap((part) => part.split(/\s+or\s+/i))
      .map((x) => x.trim().replace(/\.$/, "").replace(/\([^)]*\)/g, "").trim())
      // Search with the corrected spelling; Rahul's Goals text is untouched.
      .map((x) => x.replace(/\btecnical\b/gi, "Technical")
        .replace(/\bresponsbile\b/gi, "Responsible"))
      .filter((x) => x.length > 1),
  );
}

type ParsedGoals = {
  titles: string[]; domains: string[]; locations: string[];
  locationExclusions: string[]; industries: string[];
  alternateIndustries: string[]; targetCompanies: string[];
};

function parseGoalsForSearch(g: typeof emptyGoals): ParsedGoals {
  // "… Product Manager in Internal Developer Portal or Developer
  // Productivity or CI/CD …" — titles before "in", domains after it.
  let titles: string[] = [];
  let domains: string[] = [];
  const inParts = g.targetRoles.split(/\s+in\s+/i);
  if (inParts.length > 1 && (inParts[0] ?? "").trim()) {
    titles = splitOrList(inParts[0] ?? "");
    domains = splitOrList(inParts.slice(1).join(" in "))
      .filter((d) => d.split(/\s+/).length <= 5);
  } else {
    titles = splitOrList(g.targetRoles);
  }

  const locations: string[] = [];
  const locationExclusions: string[] = [];
  for (const line of g.locations.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)) {
    const [main = "", excluded = ""] = line.split(/\s+(?:except|excluding)\s+/i);
    if (excluded) locationExclusions.push(...splitOrList(excluded));
    for (const part of main.split(/\s+or\s+/i)) {
      const clean = part.replace(/\([^)]*\)/g, "").trim();
      if (!clean) continue;
      // "Northern California - Bay Area" searches as "Bay Area";
      // "Remote - Available after 8 AM Pacific" searches as "Remote".
      const term = /^remote\b/i.test(clean)
        ? "Remote"
        : (clean.split(/\s+-\s+/).pop() ?? clean).trim();
      if (term) locations.push(term);
    }
  }

  const alternateMatch = g.notes.match(
    /alternative industries[^.]*?(?:eg|e\.g\.|:|-)\s*([^.]+)/i);
  return {
    titles,
    domains,
    locations: dedupeList(locations),
    locationExclusions: dedupeList(locationExclusions),
    industries: splitOrList(g.industries),
    alternateIndustries: alternateMatch
      ? splitOrList(
          (alternateMatch[1] ?? "")
            .replace(/^(?:eg|e\.g\.)\s*-?\s*/i, "")
            .split(/\s+-\s+basically\b/i)[0] ?? "",
        ).filter((x) => x.split(/\s+/).length <= 4 && !/any company/i.test(x))
      : [],
    targetCompanies: splitOrList(g.targetCompanies)
      .filter((c) => !/no specific|none|any company|open to/i.test(c)),
  };
}

function orGroup(items: string[], quote = true): string {
  if (!items.length) return "";
  const parts = items.map((i) => (quote ? `"${i.replace(/"/g, "")}"` : i));
  return parts.length === 1 ? (parts[0] ?? "") : `(${parts.join(" OR ")})`;
}

function chunk<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

// Every query carries every target role (as an OR group) so no title is
// dropped, and locations/domains/portals are covered in full across the
// query set: one general-web query per location, domain queries, the
// default ATS boards, target companies, and Rahul's portals in batches.
function buildSearchQueries(
  goals: typeof emptyGoals, parsed: ParsedGoals, portals: Portal[],
  taskInstructions: string,
): string[] {
  const titlesOr = orGroup(parsed.titles);
  if (!titlesOr) {
    return taskInstructions.trim() ? [taskInstructions.trim().slice(0, 300)] : [];
  }
  const locationsOr = orGroup(parsed.locations);
  const selectedRoleTypes = splitList(goals.roleTypes)
    .filter((r) => ROLE_TYPE_OPTIONS.includes(r));
  const roleTypeTerms: Record<string, string> = {
    Contract: "contract", "Part-Time": "part-time", "Full-Time": "full-time",
    Volunteering: "volunteer", "Non-Profit": "nonprofit",
  };
  const roleTypeQuery = selectedRoleTypes.length > 0
    && selectedRoleTypes.length < ROLE_TYPE_OPTIONS.length
    ? ` ${orGroup(selectedRoleTypes.map((r) => roleTypeTerms[r] ?? "").filter(Boolean))}`
    : "";
  const tidy = (q: string) => q.replace(/\s+/g, " ").trim();
  const queries: string[] = [];
  // Matching starts at the query: every query pairs the titles with the
  // product functions Rahul named — Platforms, Search, AI, DevTools and
  // the internal-developer surfaces in Goals — so a generic Product Owner
  // role is not retrieved on title alone. Industry does not matter and is
  // never a query term or a negative: the same Platforms/Search/AI/
  // DevTools work exists in healthcare, retail, finance, trucking,
  // aerospace, non-profits, and every other sector, so no sector is
  // searched for or searched against.
  const functionTerms = dedupeList([
    ...parsed.domains, "Platforms", "Search", "AI", "DevTools", "Developer Tools",
  ]);
  const domainsOr = orGroup(functionTerms);
  const domainClause = domainsOr ? ` ${domainsOr}` : "";

  // Default: the general web, one query per location (all of them).
  for (const location of parsed.locations.length ? parsed.locations : [""]) {
    queries.push(tidy(`${titlesOr}${domainClause} jobs ${location ? orGroup([location]) : ""}${roleTypeQuery} hiring`));
  }
  // Every product function he named, in small groups so each query stays
  // specific. Industries are deliberately absent.
  for (const group of chunk(functionTerms, 2)) {
    queries.push(tidy(`${titlesOr} ${orGroup(group)} jobs ${locationsOr}`));
  }
  // Default: the big applicant-tracking boards companies post through.
  queries.push(tidy(
    `${titlesOr}${domainClause} ${locationsOr} (${DEFAULT_ATS_HOSTS.map((h) => `site:${h}`).join(" OR ")})`,
  ));
  // Target companies, when he names specific ones.
  for (const group of chunk(parsed.targetCompanies, 4)) {
    queries.push(tidy(`${titlesOr}${domainClause} ${orGroup(group)} careers jobs ${locationsOr}`));
  }
  // Rahul's own portal list from Documents, every reachable host, batched.
  const portalHosts = dedupeList(portals.map((p) => p.host));
  for (const group of chunk(portalHosts, 12)) {
    queries.push(tidy(
      `${titlesOr}${domainClause} jobs ${locationsOr} (${group.map((h) => `site:${h}`).join(" OR ")})`,
    ));
  }
  return dedupeList(queries);
}

async function loadSearchSources(db: Db) {
  const docs = await db.select().from(schema.documents).orderBy(asc(schema.documents.id));
  const sourceDocs = docs.filter(isSearchSourceDoc);
  return { docs, sourceDocs, portals: parsePortals(docs) };
}

// ---------------------------------------------------------------- search core

// Strict matching: a role must pass every hard gate and score at least
// this much against the full profile. The old bar (35, title + location)
// is what filled New Opportunities with roles a recruiter would screen
// out on domain.
const MATCH_THRESHOLD = 70;

function strictGateText(
  goals: typeof emptyGoals, parsed: ParsedGoals, floor: number | null,
  directiveRows: DirectiveRow[],
): string {
  return [
    `HARD GATES — keep=false if ANY gate fails, however good the title looks:`,
    `1. Title gate: the title is one of the target roles (${parsed.titles.join("; ") || "see Goals"}) or a clear senior variant of one.`,
    `2. Product-function gate — INDUSTRY DOES NOT MATTER: judge what the product DOES and who uses it, never the company's industry or sector. The role must own Platforms, Search, AI, or DevTools/developer tools in substance — including ${parsed.domains.join(", ") || "the product functions in Goals"}, internal developer portal/productivity/experience, CI/CD, DevOps, platform engineering, API/SDK platforms, Search/Conversational AI, Responsible AI, engineering acceleration — or another surface the candidate profile (Documents, Goals & Preferences, Online Presence) directly evidences. Platforms, Search, AI, and DevTools remain the same in all domains: the same function at a healthcare, retail, finance, trucking, aerospace, automotive, non-profit, or any other company can pass, and an unfamiliar industry is never by itself a reason to reject or score down. Equally, a technology company does not pass on industry alone. The word "platform" by itself proves nothing: pricing/business-workflow, community/member-engagement, Salesforce/business-application, consumer storefront/mobile, and generic IT/business application ownership fail only when the snippet shows no Platforms/Search/AI/DevTools substance and no profile evidence for that function — never because of the sector. If the snippet does not show what product function the role owns, keep=false for a new addition; do not infer fit from the company name or industry.`,
    `3. Seniority gate: clearly above Associate level per Goals (${goals.seniority || "not stated"}); junior/associate/entry titles fail.`,
    `4. Location gate: inside the acceptable locations (${parsed.locations.join("; ") || "see Goals"}) and outside every exclusion (${parsed.locationExclusions.join("; ") || "none"}). Remote roles must be compatible with the remote terms in Goals.`,
    floor
      ? `5. Salary gate: his floor is $${floor.toLocaleString("en-US")}. If a stated salary range's top is below the floor, keep=false. If no salary is stated, do not reject for salary, but cap matchScore at 84.`
      : `5. Salary gate: reject only when a stated salary clearly clashes with Goals.`,
    `6. Exclusions gate: companies to avoid (${splitList(goals.avoidCompanies).join("; ") || "none"}), deal-breakers, and stated visa/work-authorization constraints that clash with Goals all fail. Work Type and Role Type list every acceptable option (empty means all): fail only when the posting clearly shows a type outside those lists.`,
    `Scoring, calibrated against the candidate profile below (resumes, supporting documents, Online Presence), not the title alone: 90+ exceptional (title, product function, seniority, location, and profile evidence all line up; industry is not scored); 80-89 strong; 70-79 plausible but with a real gap; below ${MATCH_THRESHOLD} keep=false. recruiterRisk=high when a recruiter would likely screen him out on product function/profile evidence, seniority, location, or salary — never on company industry alone — those are keep=false. matchReason must cite the product function AND the specific profile evidence that fits it.`,
    directiveRows.length
      ? `Rahul's standing directives from the in-space chat — obey these; where they conflict, the later one wins:\n${directivesText(directiveRows)}`
      : "",
  ].filter(Boolean).join("\n");
}

// Re-judges roles still sitting in New against the gates and the full
// profile, refreshing only the match score and note. It NEVER moves a
// role to Closed: only Rahul closes a role, by Rejecting it or Marking
// Closed with a reason. Weaker matches are flagged in place for his call.
async function rescreenNewOpportunities(
  ctx: Ctx, goals: typeof emptyGoals, parsed: ParsedGoals,
  profile: MatchProfile, directiveRows: DirectiveRow[],
): Promise<{ checked: number; flagged: number; kept: number }> {
  const db = ctx.db<typeof schema>();
  const fresh = (await db.select().from(schema.opportunities)
    .where(eq(schema.opportunities.status, "new"))
    .orderBy(asc(schema.opportunities.id))).slice(0, 24);
  if (!fresh.length) return { checked: 0, flagged: 0, kept: 0 };
  const floor = salaryFloor(goals);
  const feedback = approvalFeedbackText(await db.select().from(schema.opportunities));
  const batches = chunk(fresh, 12);
  const judged = await Promise.all(batches.map((batch) => ctx.inference.complete(
    [
      `Re-screen these already-tracked job postings for Rahul against the gates. Judge only from what is shown. Industry does not matter: Platforms, Search, AI, and DevTools transfer across domains, so never mark keep=false for the company sector. This recheck only refreshes scores and notes; it never closes a role.`,
      `\nGoals & Preferences:\n${goalsText(goals)}`,
      `\n${strictGateText(goals, parsed, floor, directiveRows)}`,
      profile.text ? `\nCandidate profile (uploaded resumes, supporting documents, Online Presence):\n${profile.text}` : "",
      feedback ? `\n${feedback}` : "",
      `\nPostings:\n${batch.map((o) => `ID ${o.id}: ${o.title} @ ${o.company} — ${o.location}${o.salary ? ` — ${o.salary}` : ""}\n${o.summary}\nPrevious match note: ${o.matchReason}`).join("\n\n")}`,
      `\nReturn one judgment per posting. reason is one sentence naming the gate that failed, or the product function plus profile evidence that fits.`,
    ].filter(Boolean).join("\n"),
    {
      timeout_secs: 90,
      schema: z.object({
        judgments: z.array(z.object({
          id: z.number(), keep: z.boolean(), domainFit: z.boolean(),
          matchScore: z.number().int().min(0).max(100), reason: z.string(),
        })).max(12),
      }),
    },
  ).catch(() => null)));
  let flagged = 0;
  let kept = 0;
  let checked = 0;
  for (const out of judged) {
    for (const j of out?.judgments ?? []) {
      const target = fresh.find((o) => o.id === j.id);
      if (!target) continue;
      checked += 1;
      const passes = j.keep && j.domainFit && j.matchScore >= MATCH_THRESHOLD
        && passesSalaryFloor(target.salary || null, floor);
      if (passes) {
        kept += 1;
        await db.update(schema.opportunities).set({
          matchScore: j.matchScore, matchReason: j.reason.slice(0, 400),
          updatedAt: new Date(),
        }).where(eq(schema.opportunities.id, target.id));
      } else {
        // Flagged in place, still in New. Rahul alone decides whether to
        // Reject it or Mark Closed with a reason.
        flagged += 1;
        await db.update(schema.opportunities).set({
          matchScore: j.matchScore,
          matchReason: `Weaker Match On Recheck: ${j.reason}`.slice(0, 400),
          updatedAt: new Date(),
        }).where(eq(schema.opportunities.id, target.id));
      }
    }
  }
  if (checked) ctx.invalidateQueries();
  return { checked, flagged, kept };
}

async function runSearchTask(ctx: Ctx, task: TaskRow): Promise<{ summary: string; added: number }> {
  const db = ctx.db<typeof schema>();
  const started = new Date();
  const [run] = await db.insert(schema.taskRuns)
    .values({ taskId: task.id, startedAt: started, status: "running" }).returning();
  const finish = async (summary: string, added: number, status = "done") => {
    const now = new Date();
    if (run) {
      await db.update(schema.taskRuns)
        .set({ finishedAt: now, status, summary, addedCount: added })
        .where(eq(schema.taskRuns.id, run.id));
    }
    await db.update(schema.tasks)
      .set({
        lastRunAt: now, lastSummary: summary,
        nextRunAt: nextRun(task.frequency, now, task.runTime, task.runTimezone),
      })
      .where(eq(schema.tasks.id, task.id));
    ctx.invalidateQueries();
    return { summary, added };
  };

  try {
    const goalsRow = await loadGoals(db);
    const goals = goalsRow ?? emptyGoals;
    // Everything in Goals & Preferences counts — every target role, every
    // location, every domain — plus Rahul's portal list from Documents.
    const parsed = parseGoalsForSearch(goals);
    const { sourceDocs, portals } = await loadSearchSources(db);
    const unreadSourceDocs = sourceDocs.filter(needsSourceRead);
    if (parsed.titles.length === 0 && !task.instructions.trim()) {
      return finish("No target roles set yet. Add them in Goals & Preferences, then run this again.", 0);
    }

    const queries = buildSearchQueries(goals, parsed, portals, task.instructions);
    const portalHostCount = dedupeList(portals.map((p) => p.host)).length;
    const coverageNote = [
      `Searched ${queries.length} ${queries.length === 1 ? "query" : "queries"}`,
      parsed.titles.length
        ? `covering all ${parsed.titles.length} target roles`
          + (parsed.locations.length
            ? ` and all ${parsed.locations.length} locations (${parsed.locations.join(", ")})`
            : "")
        : "",
      portals.length
        ? `across the general web, the default boards (Greenhouse, Lever, Ashby, Workday), and ${portalHostCount} portals from ${dedupeList(sourceDocs.map((d) => d.name)).join(", ")}`
        : "across the general web and the default boards (Greenhouse, Lever, Ashby, Workday)",
    ].filter(Boolean).join(" ") + ".";
    const unreadNote = unreadSourceDocs.length
      ? ` Note: ${unreadSourceDocs.map((d) => d.name).join(", ")} has not been read yet, so its portals were not included — open the Search Agent or Documents tab once and it will be read automatically.`
      : "";

    // A run's job is finding matches: judge new postings against the
    // full profile (Documents, Goals & Preferences, Online Presence) plus
    // every standing chat directive. A run never re-judges or moves roles
    // already tracked — closing is Rahul's call alone (Reject, or Mark
    // Closed with a reason), so existing sections are left untouched.
    const profile = await buildMatchProfile(db);
    const compactProfile = await buildMatchProfile(db, "compact");
    const directiveRows = await loadDirectives(db);
    const floor = salaryFloor(goals);

    // Bounded concurrency so a wide query set cannot swamp the run.
    type SearchOut = Awaited<ReturnType<typeof ctx.tool.web_search>> | null;
    const searches: SearchOut[] = [];
    for (const group of chunk(queries, 5)) {
      searches.push(...await Promise.all(
        group.map((q) => ctx.tool.web_search(q).catch(() => null)),
      ));
    }
    type Result = { title: string; url: string; source: string; snippet: string };
    const seen = new Set<string>();
    const perQuery: Result[][] = searches.map((s) => {
      const out: Result[] = [];
      for (const r of s?.content.results ?? []) {
        if (!r.url || r.is_index_page || seen.has(r.url)) continue;
        seen.add(r.url);
        out.push({
          title: r.title, url: r.url, source: r.source ?? "",
          snippet: (r.snippet ?? "").slice(0, 360),
        });
      }
      return out;
    });
    // Interleave by query so portal and product-function results are screened too,
    // instead of the first queries filling the whole screening budget.
    const results: Result[] = [];
    for (let i = 0; results.length < 24; i += 1) {
      let progressed = false;
      for (const list of perQuery) {
        const item = list[i];
        if (item) { results.push(item); progressed = true; }
        if (results.length >= 24) break;
      }
      if (!progressed) break;
    }
    if (results.length === 0) {
      return finish(`${coverageNote} No postings came back this time. Try broadening roles or locations in Goals & Preferences.${unreadNote}`, 0);
    }

    const existing = await db.select().from(schema.opportunities);
    const feedback = approvalFeedbackText(existing);
    const existingUrls = new Set(existing.map((o) => o.url));
    const existingKeys = new Set(existing.map((o) => `${norm(o.company)}|${norm(o.title)}`));
    const avoid = splitList(goals.avoidCompanies).map(norm).filter(Boolean);

    // Two-stage screening. Stage 1 judges the hard gates from the snippet
    // alone (no profile text) in small batches; stage 2 scores only the
    // shortlist against the full profile. One giant profile+results prompt
    // timed out, and parallel profile batches timed out too — this shape
    // keeps every inference call small.
    const screenBatch = (batch: Result[]) => ctx.inference.complete(
      [
        `You are screening job postings for Rahul. Task: ${task.title}. ${task.instructions}`,
        `\nGoals & Preferences — consider ALL of this, every field:\n${goalsText(goals)}`,
        parsed.titles.length
          ? `\nAll target roles: ${parsed.titles.join("; ")}`
            + (parsed.domains.length ? `\nAll target product functions: ${parsed.domains.join("; ")}; Platforms; Search; AI; DevTools (industry does not matter)` : "")
            + (parsed.locations.length ? `\nAll acceptable locations: ${parsed.locations.join("; ")}` : "")
            + (parsed.locationExclusions.length
              ? `\nLocation exclusions: ${parsed.locationExclusions.join("; ")}`
              : "")
          : "",
        `\n${strictGateText(goals, parsed, floor, directiveRows)}`,
        portals.length
          ? `\nSome postings came from Rahul's curated portal list (${portals.length} portals from Documents). A posting from one of his portals is not automatically a match — same gates apply.`
          : "",
        `\nAlready tracked (skip duplicates): ${existing.slice(0, 60).map((o) => `${o.title} @ ${o.company}`).join("; ") || "none"}`,
        `\nSearch results:\n${batch.map((r, i) => `[${i + 1}] ${r.title}\nURL: ${r.url}\nSource: ${r.source}\n${r.snippet}`).join("\n\n")}`,
        `\nReturn only real, individual job postings (not search/index/listing pages, not articles), copying each URL exactly. Name the productSurface (product function) the role owns as shown in the snippet; domainFit only when that function passes the product-function gate. Company industry never decides domainFit. summary is 1-2 sentences. salary only if stated, else null. When in doubt on any hard gate, keep=false — fewer, stronger matches beat a long list he has to reject.`,
      ].filter(Boolean).join("\n"),
      {
        timeout_secs: 90,
        schema: z.object({
          postings: z.array(z.object({
            title: z.string(), company: z.string(), location: z.string(), url: z.string(),
            salary: z.string().nullable(), summary: z.string(),
            productSurface: z.string(), domainFit: z.boolean(),
            recruiterRisk: z.enum(["low", "medium", "high"]),
            matchScore: z.number().int().min(0).max(100), matchReason: z.string(), keep: z.boolean(),
          })).max(8),
        }),
      },
    ).catch(() => null);
    // Sequential with one retry: parallel inference batches kept timing
    // out in testing, while single calls complete.
    const screened: (Awaited<ReturnType<typeof screenBatch>>)[] = [];
    for (const batch of chunk(results, 8)) {
      screened.push(await screenBatch(batch) ?? await screenBatch(batch));
    }
    const stage1 = screened.flatMap((b) => b?.postings ?? []);
    const failedBatches = screened.filter((b) => b === null).length;
    if (!stage1.length && failedBatches === screened.length) {
      return finish(
        `${coverageNote} Screening hit a problem this run, so nothing new was added. Run it again in a few minutes.${unreadNote}`,
        0, "failed",
      );
    }

    // Stage 2: score the gate-passing shortlist against his resumes,
    // supporting documents, and Online Presence.
    const shortlist = stage1
      .filter((p) => p.keep && p.domainFit && p.recruiterRisk !== "high"
        && p.matchScore >= 60 && passesSalaryFloor(p.salary, floor))
      .sort((a, b) => b.matchScore - a.matchScore)
      .slice(0, 12);
    type FinalPosting = (typeof shortlist)[number] & { profileEvidence: string };
    let postings: FinalPosting[] = shortlist.map((p) => ({ ...p, profileEvidence: "" }));
    if (shortlist.length && compactProfile.text) {
      const scored = await ctx.inference.complete(
        [
          `Score these shortlisted job postings against Rahul's actual profile. They already passed title/product-function/location gates; now judge whether his evidence makes him a credible candidate a recruiter would advance.`,
          `\nGoals & Preferences:\n${goalsText(goals)}`,
          `\n${strictGateText(goals, parsed, floor, directiveRows)}`,
          `\nCandidate profile — uploaded resumes, supporting documents, Online Presence:\n${compactProfile.text}`,
          feedback ? `\n${feedback}` : "",
          `\nShortlist:\n${shortlist.map((p, i) => `[${i + 1}] ${p.title} @ ${p.company} — ${p.location}${p.salary ? ` — ${p.salary}` : ""}\nProduct function: ${p.productSurface}\n${p.summary}`).join("\n\n")}`,
          `\nReturn one judgment per shortlist item, by index. keep=false when his profile does not credibly evidence this product function, whatever the title. An unfamiliar company industry is not a gap when the Platforms/Search/AI/DevTools function and profile evidence transfer. profileEvidence names the specific resume/document/presence evidence that fits (or the gap). matchReason is one sentence citing product function plus profile evidence.`,
        ].join("\n"),
        {
          timeout_secs: 90,
          schema: z.object({
            judgments: z.array(z.object({
              index: z.number().int(), keep: z.boolean(),
              profileEvidence: z.string(),
              recruiterRisk: z.enum(["low", "medium", "high"]),
              matchScore: z.number().int().min(0).max(100), matchReason: z.string(),
            })).max(12),
          }),
        },
      ).catch(() => null);
      if (scored) {
        postings = scored.judgments.flatMap((j) => {
          const base = shortlist[j.index - 1];
          if (!base) return [];
          return [{
            ...base, keep: j.keep, profileEvidence: j.profileEvidence,
            recruiterRisk: j.recruiterRisk, matchScore: j.matchScore,
            matchReason: j.matchReason,
          }];
        });
      }
    }

    const resultByUrl = new Map(results.map((r) => [r.url, r]));
    let added = 0;
    const candidates = postings
      .filter((p) => p.keep && p.domainFit && p.recruiterRisk !== "high"
        && p.matchScore >= MATCH_THRESHOLD && resultByUrl.has(p.url)
        && passesSalaryFloor(p.salary, floor))
      .filter((p) => !existingUrls.has(p.url))
      .filter((p) => !existingKeys.has(`${norm(p.company)}|${norm(p.title)}`))
      .filter((p) => !avoid.some((a) => a && norm(p.company).includes(a)))
      .sort((a, b) => b.matchScore - a.matchScore)
      .slice(0, 10);
    for (const p of candidates) {
      await db.insert(schema.opportunities).values({
        title: p.title.slice(0, 200), company: p.company.slice(0, 120),
        location: p.location.slice(0, 120), url: p.url,
        source: resultByUrl.get(p.url)?.source ?? "", salary: (p.salary ?? "").slice(0, 80),
        summary: p.summary.slice(0, 600), matchScore: p.matchScore,
        matchReason: [p.matchReason, p.profileEvidence ? `Profile evidence: ${p.profileEvidence}` : ""]
          .filter(Boolean).join(" ").slice(0, 600), status: "new",
      });
      added += 1;
    }

    const parts = [
      coverageNote,
      profileSourceNote(profile),
      added > 0
        ? `Added ${added} new ${added === 1 ? "opportunity" : "opportunities"} scoring ${MATCH_THRESHOLD}+ against your Documents and Goals & Preferences (industry does not matter).`
        : `No new postings cleared the match gates at ${MATCH_THRESHOLD}+ this run — nothing weak was added, and nothing already tracked was moved.`,
    ];
    if (failedBatches) {
      parts.push(`(${failedBatches} screening ${failedBatches === 1 ? "batch" : "batches"} timed out and were skipped.)`);
    }
    return finish(parts.join(" ") + unreadNote, added);
  } catch (e) {
    const msg = e instanceof Error ? e.message : "Search failed.";
    return finish(`Search hit a problem: ${msg}`, 0, "failed");
  }
}

// ------------------------------------------------------------------- actions

export const Actions = {
  getActiveTab: defineAction({
    description: "Returns the tab Rahul was last on, so reopening The Search lands there instead of resetting to Chat.",
    request: z.object({}),
    response: z.object({
      tab: z.enum(TAB_IDS).nullable(), at: z.number().nullable(),
    }),
    async handler(ctx) {
      const saved = await loadActiveTab(ctx.db<typeof schema>());
      return { tab: saved?.tab ?? null, at: saved?.at ?? null };
    },
  }),

  setActiveTab: defineAction({
    description: "Remembers the tab Rahul just opened, with the time he chose it, so it is retained across opens and devices.",
    request: z.object({
      tab: z.enum(TAB_IDS),
      at: z.number().int().min(0),
    }),
    response: z.object({ tab: z.enum(TAB_IDS), at: z.number() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const saved = await loadActiveTab(db);
      // Newest selection wins: a stale save (slow request, another
      // device) never overwrites a later choice.
      if (saved && saved.at >= args.at) return saved;
      const value = JSON.stringify({ tab: args.tab, at: args.at });
      if (saved) {
        await db.update(schema.meta).set({ value })
          .where(eq(schema.meta.key, ACTIVE_TAB_KEY));
      } else {
        await db.insert(schema.meta).values({ key: ACTIVE_TAB_KEY, value });
      }
      return { tab: args.tab, at: args.at };
    },
  }),

  getCounts: defineAction({
    description: "Counts of opportunities awaiting review, for the tab badge.",
    request: z.object({}),
    response: z.object({ newCount: z.number(), approvedCount: z.number() }),
    async handler(ctx) {
      // Runs on first load: guarantees the pre-created daily search task exists.
      await ensureSeeded(ctx);
      const db = ctx.db<typeof schema>();
      const [fresh] = await db.select({ n: count() }).from(schema.opportunities)
        .where(eq(schema.opportunities.status, "new"));
      const [approved] = await db.select({ n: count() }).from(schema.opportunities)
        .where(eq(schema.opportunities.status, "approved"));
      return { newCount: fresh?.n ?? 0, approvedCount: approved?.n ?? 0 };
    },
  }),

  // -------------------------------------------------------------- chat
  listChat: defineAction({
    description: "Lists the job-search chat thread, oldest first, with the main-agent sync state and active chat directives count.",
    request: z.object({}),
    response: z.object({
      messages: z.array(chatShape),
      sync: z.object({
        lastSyncedAt: z.string().nullable(),
        pendingUserMessages: z.number(),
        activeDirectives: z.number(),
      }),
    }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      const rows = await db.select().from(schema.chatMessages)
        .orderBy(desc(schema.chatMessages.id)).limit(80);
      const sync = await loadChatSync(db);
      const pending = (await db.select().from(schema.chatMessages)
        .where(eq(schema.chatMessages.role, "user")))
        .filter((m) => m.id > sync.throughId).length;
      const directives = await loadDirectives(db);
      return {
        messages: rows.reverse().map((m) => ({
          id: m.id, role: m.role, content: m.content, createdAt: m.createdAt.toISOString(),
        })),
        sync: {
          lastSyncedAt: sync.syncedAt,
          pendingUserMessages: pending,
          activeDirectives: directives.length,
        },
      };
    },
  }),

  getChatSync: defineAction({
    description: "For the main-agent chat-sync review: returns in-space chat messages not yet synced to the main agent, plus active directives and pipeline counts.",
    request: z.object({}),
    response: z.object({
      throughId: z.number(),
      lastSyncedAt: z.string().nullable(),
      newMessages: z.array(chatShape),
      directives: z.array(z.object({
        id: z.number(), category: z.string(), directive: z.string(),
        sourceMessageId: z.number().nullable(), createdAt: z.string(),
      })),
      counts: z.object({
        newCount: z.number(), approvedCount: z.number(),
        applicationPendingCount: z.number(), appliedCount: z.number(),
        possibilityCount: z.number(), closedCount: z.number(),
      }),
    }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      const sync = await loadChatSync(db);
      const rows = (await db.select().from(schema.chatMessages)
        .orderBy(asc(schema.chatMessages.id)))
        .filter((m) => m.id > sync.throughId)
        .slice(0, 100);
      const directives = await loadDirectives(db);
      const opps = await db.select().from(schema.opportunities);
      const n = (status: string) => opps.filter((o) => o.status === status).length;
      return {
        throughId: sync.throughId,
        lastSyncedAt: sync.syncedAt,
        newMessages: rows.map((m) => ({
          id: m.id, role: m.role, content: m.content,
          createdAt: m.createdAt.toISOString(),
        })),
        directives: directives.map((d) => ({
          id: d.id, category: d.category, directive: d.directive,
          sourceMessageId: d.sourceMessageId,
          createdAt: d.createdAt.toISOString(),
        })),
        counts: {
          newCount: n("new"), approvedCount: n("approved"),
          applicationPendingCount: n("approved"),
          appliedCount: n("applied"), possibilityCount: n("possibility"),
          closedCount: n("closed"),
        },
      };
    },
  }),

  markChatSynced: defineAction({
    description: "Marks in-space chat messages as read and recorded by the main agent, with a short summary of what was synced.",
    request: z.object({
      throughId: z.number().int().min(0),
      summary: z.string().trim().min(1).max(1000),
    }),
    response: z.object({ ok: z.boolean(), throughId: z.number() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const current = await loadChatSync(db);
      const throughId = Math.max(current.throughId, args.throughId);
      await saveChatSync(db, {
        throughId,
        syncedAt: new Date().toISOString(),
        summary: args.summary,
      });
      ctx.invalidateQueries();
      return { ok: true, throughId };
    },
  }),

  sendChat: defineAction({
    description: "Sends a message to Jarvis in The Search chat and returns his reply; every message syncs directly to the main agent, feedback is saved as a standing directive, and he can manage goals, tasks, and opportunities, run a search, or request app changes from here.",
    request: z.object({
      text: z.string().trim().min(1).max(4000),
      clientId: z.string().min(1).max(80),
    }),
    response: z.object({ userMessage: chatShape, assistantMessage: chatShape }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      let [userRow] = await db.select().from(schema.chatMessages)
        .where(eq(schema.chatMessages.clientId, args.clientId)).limit(1);
      if (!userRow) {
        [userRow] = await db.insert(schema.chatMessages)
          .values({ role: "user", content: args.text, clientId: args.clientId }).returning();
      }
      if (!userRow) throw new Error("Could not save your message.");
      const userMessage = {
        id: userRow.id, role: "user" as const, content: userRow.content,
        createdAt: userRow.createdAt.toISOString(),
      };

      const goalsRow = await loadGoals(db);
      const goals = goalsRow ?? emptyGoals;
      const docs = await db.select().from(schema.documents).orderBy(desc(schema.documents.id));
      const presenceRows = await loadPresence(db);
      const profile = await buildMatchProfile(db);
      const directiveRows = await loadDirectives(db);
      const sync = await loadChatSync(db);
      const [latestAnalysis] = await db.select().from(schema.resumeAnalyses)
        .orderBy(desc(schema.resumeAnalyses.id)).limit(1);
      const opps = await db.select().from(schema.opportunities)
        .orderBy(desc(schema.opportunities.foundAt)).limit(80);
      const taskRows = await db.select().from(schema.tasks).orderBy(asc(schema.tasks.id));
      const history = await db.select().from(schema.chatMessages)
        .orderBy(desc(schema.chatMessages.id)).limit(13);
      const counts = (s: string) => opps.filter((o) => o.status === s).length;
      const parsed = parseGoalsForSearch(goals);

      let reply: string;
      let appliedSideEffect = "none";
      let savedDirectives = 0;
      try {
        const out = await ctx.inference.complete(
          [
            `Conversation so far:\n${history.reverse().map((m) => `${m.role === "user" ? "Rahul" : "Jarvis"}: ${m.content}`).join("\n\n")}`,
            `\n--- Context from The Search ---\nGoals & Preferences:\n${goalsText(goals)}`,
            profile.text
              ? `Candidate profile (uploaded resumes, supporting documents, Online Presence — this is what matching uses; ground profile claims in it):\n${profile.text}`
              : "No readable resumes or Online Presence text yet.",
            directiveRows.length
              ? `Standing directives Rahul already gave in this chat (already applied to every search run; later ones win on conflict):\n${directivesText(directiveRows)}`
              : "No standing chat directives yet.",
            `How matching works now (explain accurately if asked): hard gates — target title AND a Platforms/Search/AI/DevTools product function in substance (${parsed.domains.join(", ") || "see Goals"}, plus Platforms, Search, AI, DevTools) or a function his Documents/Goals & Preferences/Online Presence directly evidence — plus seniority, location/exclusions, salary floor${salaryFloor(goals) ? ` ($${salaryFloor(goals)?.toLocaleString("en-US")})` : ""}, companies to avoid, and standing directives. INDUSTRY DOES NOT MATTER: Platforms, Search, AI, and DevTools remain the same in all domains, so a matching function in any sector can pass and industry never lowers a score. Only postings scoring ${MATCH_THRESHOLD}+ are added to New. Search runs, rechecks, and inactive-posting suspicions NEVER move a tracked role to Closed — only Rahul closes a role, by Rejecting it (Closed Reason: Rejected) or Marking Closed and selecting Withdrawn, Rejected, Filled, Inactive, or Ghosted. Every section (New, Application Pending, Applied, Possibilities) has a Mark Closed control with those reasons. Approving a role asks whether he has applied: yes moves it to Applied with the application date tracked, not yet moves it to Application Pending until he marks it Applied. Approved, applied, and interviewing roles — and roles he Rejected — calibrate future match scoring (product function and profile evidence, never industry), on top of Documents and Goals & Preferences.`,
            (() => {
              const portals = parsePortals(docs);
              const unread = docs.filter(needsSourceRead);
              return `Where roles are searched: the general web plus Greenhouse, Lever, Ashby, and Workday, with queries pairing ALL target roles (${parsed.titles.join("; ") || "none set"}) with the target product functions (Platforms, Search, AI, DevTools — never an industry) and covering ALL locations (${parsed.locations.join("; ") || "none set"}). ${portals.length ? `Plus ${dedupeList(portals.map((p) => p.host)).length} portals from his Documents source list, searched in batches.` : "He can widen the ground by adding a portal list in Documents."}${unread.length ? ` ${unread.map((d) => d.name).join(", ")} still needs its first read, which happens automatically when he opens Search Agent or Documents.` : ""}`;
            })(),
            `Online Presence links: ${presenceRows.length ? presenceRows.map((p) => `${PRESENCE_LABELS[p.kind]} ${p.url} (building resume: ${p.includeInResume ? "on" : "off"}, role search: ${p.includeInSearch ? "on" : "off"})`).join("; ") : "none added yet"}`,
            latestAnalysis
              ? `Latest resume analysis of ${latestAnalysis.sourceLabel}: overall ${latestAnalysis.overallScore}/100, ATS ${latestAnalysis.atsScore}/100, impact ${latestAnalysis.impactScore}/100, clarity ${latestAnalysis.clarityScore}/100${latestAnalysis.goalFitScore !== null ? `, goal fit ${latestAnalysis.goalFitScore}/100` : ""}. Summary: ${latestAnalysis.summary.slice(0, 600)} Priority fixes: ${latestAnalysis.priorityFixesMd.slice(0, 900)}`
              : "No resume analysis yet. He can run one with Analyze Resume in the Documents tab.",
            `Opportunities: ${counts("new")} new, ${counts("approved")} application pending (approved, not yet applied), ${counts("applied")} applied, ${counts("possibility")} interviewing, ${counts("closed")} closed.`,
            opps.filter((o) => o.status !== "closed").length
              ? `Open opportunities (use these IDs for update_opportunity): ${opps.filter((o) => o.status !== "closed").slice(0, 20).map((o) => `#${o.id} [${SECTION_LABELS[o.status]}] ${o.title} @ ${o.company}${o.matchScore !== null ? ` (${o.matchScore} match)` : ""}`).join("; ")}`
              : "",
            `Search tasks (use these IDs for update_task): ${taskRows.length ? taskRows.map((t) => `#${t.id} "${t.title}" (${t.frequency === "daily" && t.runTime ? `daily at ${t.runTime} ${t.runTimezone}` : t.frequency}${t.enabled ? "" : ", paused"}${t.nextRunAt ? `, next run ${t.nextRunAt.toISOString()}` : ""}${t.lastSummary ? `, last: ${t.lastSummary.slice(0, 200)}` : ""})`).join("; ") : "none"}`,
            `Chat sync: this in-space chat is the home for everything about The Search and the app itself — search management, app/UI/code change requests, and GitHub. EVERY message Rahul sends here is synced directly to the Jarvis outside the space, who records it and acts on anything this chat cannot do itself (app changes, GitHub pushes), posting the outcome back into this thread (last synced ${sync.syncedAt ?? "not yet"}). Never tell him to repeat something in the main chat; if he asks for an app change, confirm it is synced and will be picked up from here, and do not claim the change is already made. ${GITHUB_WORKFLOW_TEXT}`,
            `\nRahul's new message is the last one above. Reply as Jarvis and manage the search from here:
- directives: extract every durable instruction, preference, app decision, or piece of match-quality feedback in his message as a standing directive future runs must obey (category: matching, preferences, profile, or management). Feedback like "these roles do not match my profile" MUST become a directive stating the rule to apply, not just an apology. A "yes" confirming a change you proposed is a directive capturing that change. Durable app/GitHub decisions (repo, branch workflow, where discussion lives) are management directives. Pure questions and one-off requests get no directive. Do not restate directives already listed above.
- sideEffect: create_task (title/instructions/frequency) to add a task (never write task instructions that close roles automatically); update_task (taskId plus title/instructions/frequency/enabled) to edit, pause, or resume one — the Daily Run Time itself is changed with the picker in Search Agent, point there for time-of-day changes; run_search to find jobs now (it only adds matches to New; it never moves tracked roles); recheck_opportunities to refresh match scores/notes in New without a new search (it flags weaker matches in place and never closes anything); update_goals when he states preferences (fill only stated fields, merging sensibly; Work Type options Remote/Hybrid/On-site, Role Type options Contract/Part-Time/Full-Time/Volunteering/Non-Profit, both multi-select, empty means all; industry is context only and never a matching filter); update_opportunity (opportunityId, opportunityStatus, closedReason) ONLY for a move Rahul explicitly asks for on a named role. Approve flow, same as the Approve button: if he approves a named role and says he has applied, opportunityStatus=applied (the application date is tracked); if he approves and says he has not applied yet, opportunityStatus=approved, which is the Application Pending section; if he approves without saying whether he has applied, do NOT move it — ask "Have you applied to it yet?" so it lands in Applied or Application Pending, sideEffect none. Closing rules: never close a role on your own judgment, on match feedback, on a recheck, or because a posting looks inactive. If Rahul explicitly says Reject a named role, opportunityStatus=closed and closedReason=Rejected. If he explicitly says Mark Closed with a reason, closedReason is exactly one of Withdrawn, Rejected, Filled, Inactive, Ghosted. If he says close a named role without a reason (and did not say Reject), do NOT close it — ask which of those five reasons, sideEffect none. Otherwise none.
- When he gives feedback or confirms a stricter filter, apply it now (directive plus recheck_opportunities or run_search as he asked) instead of asking whether to apply it. Feedback changes future matching and flags; it never by itself closes tracked roles. Only ask a clarifying question when the action is genuinely ambiguous or destructive, when a requested closure has no Closed Reason, or when he approves a role without saying whether he has applied.
- Do not claim a side effect is done; the system appends confirmation with real counts. Keep replies focused; markdown sparingly.`,
          ].filter(Boolean).join("\n"),
          {
            timeout_secs: 120,
            system:
              "You are Jarvis, Rahul's job-search partner inside his space called The Search — the same Jarvis he talks to outside it, with this chat synced to him. You know his goals, resumes, documents, online presence, opportunities pipeline (New → Application Pending, for approved roles not yet applied to → Applied, with the application date tracked → Possibilities/interviewing → Closed), search tasks, and standing directives. Be direct, warm, and practical. Never invent job postings, links, or facts about his background; only use the context given. If something is missing, say exactly what would help and where in the tabs to add it.",
            schema: z.object({
              reply: z.string(),
              directives: z.array(z.object({
                category: z.enum(["matching", "preferences", "profile", "management"]),
                directive: z.string(),
              })).max(3),
              sideEffect: z.enum([
                "none", "create_task", "update_task", "run_search",
                "recheck_opportunities", "update_goals", "update_opportunity",
              ]),
              taskId: z.number().int().nullable(),
              taskTitle: z.string().nullable(),
              taskInstructions: z.string().nullable(),
              taskFrequency: z.enum(["6h", "daily", "weekly"]).nullable(),
              taskEnabled: z.boolean().nullable(),
              opportunityId: z.number().int().nullable(),
              opportunityStatus: z.enum(["new", "approved", "applied", "possibility", "closed"]).nullable(),
              closedReason: closeReasonSchema.nullable(),
              goalsPatch: z.object({
                targetRoles: z.string().nullable(), seniority: z.string().nullable(),
                locations: z.string().nullable(), workTypes: z.string().nullable(),
                roleTypes: z.string().nullable(),
                targetCompanies: z.string().nullable(), avoidCompanies: z.string().nullable(),
                visaStatus: z.string().nullable(), salaryExpectation: z.string().nullable(),
                industries: z.string().nullable(), mustHaves: z.string().nullable(),
                dealBreakers: z.string().nullable(), notes: z.string().nullable(),
              }).nullable(),
            }),
          },
        );
        reply = out.reply.trim();

        // Directives land first, so a search triggered by the same message
        // already obeys the feedback in it.
        savedDirectives = await saveDirectives(db, out.directives, userRow.id);
        if (savedDirectives) {
          reply += `\n\nSaved ${savedDirectives === 1 ? "that as a standing directive" : `those as ${savedDirectives} standing directives`} — every future search run will apply ${savedDirectives === 1 ? "it" : "them"}.`;
        }
        appliedSideEffect = out.sideEffect;

        if (out.sideEffect === "create_task" && out.taskTitle) {
          const freq = out.taskFrequency ?? "daily";
          await db.insert(schema.tasks).values({
            title: out.taskTitle.slice(0, 120),
            instructions: (out.taskInstructions ?? "").slice(0, 1000),
            frequency: freq, enabled: true, nextRunAt: nextRun(freq), createdBy: "agent",
          });
          reply += `\n\nAdded the task **${out.taskTitle}** (${freq === "6h" ? "every 6 hours" : freq}) in the Search Agent tab.`;
        } else if (out.sideEffect === "update_task" && out.taskId) {
          const [task] = await db.select().from(schema.tasks)
            .where(eq(schema.tasks.id, out.taskId)).limit(1);
          if (task) {
            const patch: Partial<TaskRow> = {};
            if (out.taskTitle) patch.title = out.taskTitle.slice(0, 120);
            if (out.taskInstructions !== null) patch.instructions = out.taskInstructions.slice(0, 1000);
            if (out.taskFrequency) {
              patch.frequency = out.taskFrequency;
              patch.nextRunAt = nextRun(out.taskFrequency, new Date(), task.runTime, task.runTimezone);
            }
            if (out.taskEnabled !== null) {
              patch.enabled = out.taskEnabled;
              if (out.taskEnabled && (!task.nextRunAt || task.nextRunAt.getTime() < Date.now())) {
                patch.nextRunAt = nextRun(patch.frequency ?? task.frequency, new Date(), task.runTime, task.runTimezone);
              }
            }
            await db.update(schema.tasks).set(patch).where(eq(schema.tasks.id, task.id));
            reply += `\n\nUpdated the task **${patch.title ?? task.title}** in the Search Agent tab.`;
          }
        } else if (out.sideEffect === "run_search") {
          await ensureSeeded(ctx);
          const [task] = await db.select().from(schema.tasks)
            .where(eq(schema.tasks.enabled, true)).orderBy(asc(schema.tasks.id)).limit(1);
          if (task) {
            const res = await runSearchTask(ctx, task);
            reply += `\n\nSearch done: ${res.summary}${res.added ? " Take a look in the Opportunities tab." : ""}`;
          } else {
            reply += "\n\nThere is no active search task right now — say the word here and I will add one, or enable one in the Search Agent tab.";
          }
        } else if (out.sideEffect === "recheck_opportunities") {
          const freshDirectives = await loadDirectives(db);
          const res = await rescreenNewOpportunities(ctx, goals, parsed, profile, freshDirectives);
          reply += res.checked
            ? `\n\nRe-screened ${res.checked} roles in New against your Documents and Goals & Preferences: ${res.kept} still look like matches, ${res.flagged} flagged as weaker in place. Nothing was moved to Closed — Reject or Mark Closed with a reason whenever you decide.`
            : "\n\nNothing in New to re-screen right now.";
        } else if (out.sideEffect === "update_opportunity" && out.opportunityId && out.opportunityStatus) {
          const [opp] = await db.select().from(schema.opportunities)
            .where(eq(schema.opportunities.id, out.opportunityId)).limit(1);
          if (opp) {
            const reason = out.opportunityStatus === "closed"
              ? (out.closedReason ?? "Rejected") : null;
            await db.update(schema.opportunities).set({
              status: out.opportunityStatus,
              closedReason: reason,
              appliedAt: out.opportunityStatus === "applied" && !opp.appliedAt
                ? new Date()
                : out.opportunityStatus === "new" || out.opportunityStatus === "approved"
                  ? null
                  : opp.appliedAt,
              updatedAt: new Date(),
            }).where(eq(schema.opportunities.id, opp.id));
            reply += `\n\nMoved **${opp.title} @ ${opp.company}** to ${SECTION_LABELS[out.opportunityStatus]}${out.opportunityStatus === "applied" ? " — application date tracked" : ""}${reason ? ` (Closed Reason: ${reason})` : ""}.`;
          }
        } else if (out.sideEffect === "update_goals" && out.goalsPatch) {
          const patch: Record<string, string> = {};
          for (const [k, v] of Object.entries(out.goalsPatch)) {
            if (typeof v === "string" && v.trim()) patch[k] = v.trim().slice(0, 1000);
          }
          if (Object.keys(patch).length) {
            const merged = { ...emptyGoals, ...(goalsRow ?? {}), ...patch };
            const values = {
              targetRoles: merged.targetRoles, seniority: merged.seniority,
              locations: merged.locations, workTypes: merged.workTypes, roleTypes: merged.roleTypes,
              targetCompanies: merged.targetCompanies, avoidCompanies: merged.avoidCompanies,
              visaStatus: merged.visaStatus, salaryExpectation: merged.salaryExpectation,
              industries: merged.industries, mustHaves: merged.mustHaves,
              dealBreakers: merged.dealBreakers, notes: merged.notes, updatedAt: new Date(),
            };
            if (goalsRow) {
              await db.update(schema.goals).set(values).where(eq(schema.goals.id, 1));
            } else {
              await db.insert(schema.goals).values({ id: 1, ...values });
            }
            reply += "\n\nSaved that to Goals & Preferences.";
          }
        }
      } catch {
        reply = "I hit a snag answering that. Your message is saved and synced directly to Jarvis outside the space — try sending again in a moment.";
      }

      const [assistantRow] = await db.insert(schema.chatMessages)
        .values({ role: "assistant", content: reply }).returning();
      if (!assistantRow) throw new Error("Could not save the reply.");

      // Every message syncs directly to the Jarvis outside the space —
      // not only actionable ones — so he is aware of everything said here
      // without Rahul repeating it in the main chat. The scheduled
      // chat-sync review remains a backstop if this handoff fails. The
      // reply above never waits on the sync; the Chat tab's sync status
      // flips to "in sync" once the main agent marks it read.
      await ctx.agent.spawnTask(
        [
          `Sync one exchange from Rahul's in-space chat in "The Search" (slug: the-search) to the main agent's awareness. This chat is the home for all discussion about The Search and the app itself; every message in it syncs directly to you.`,
          `Rahul said (message id ${userRow.id}): ${args.text}`,
          `The space replied (message id ${assistantRow.id}): ${reply.slice(0, 1500)}`,
          `Already handled inside the space: ${savedDirectives} standing directive(s) saved, side effect "${appliedSideEffect}". Do not repeat side effects or re-run searches.`,
          `Record the durable substance (feedback, preferences, decisions, app/GitHub requests, anything unresolved) in memory/daily notes so the main agent is aware of it in future conversations. If Rahul asked for something the space cannot do itself — an app/UI/code change, a GitHub push, or a question only you can answer — carry it out (app changes via the artifact builder; GitHub: only The Search code to rsharma-git/job-mango-by-muse, changes on develop first, sync main only when Rahul says so, no deploying) and post the outcome back into the in-space chat with the postChatUpdate action, so the discussion stays there. Verify via getChatSync that the directive/state is present, then call markChatSynced with throughId=${assistantRow.id} and a one-sentence summary. Do not message Rahul in the main chat about this sync unless you are blocked and need his decision.`,
        ].join("\n"),
        { expectsAction: "markChatSynced", dedupeKey: `chat-sync-${userRow.id}` },
      ).catch(() => null);
      ctx.invalidateQueries();
      return {
        userMessage,
        assistantMessage: {
          id: assistantRow.id, role: "assistant" as const, content: assistantRow.content,
          createdAt: assistantRow.createdAt.toISOString(),
        },
      };
    },
  }),

  clearChat: defineAction({
    description: "Clears the whole job-search chat thread.",
    request: z.object({}),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx) {
      await ctx.db<typeof schema>().delete(schema.chatMessages);
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  postChatUpdate: defineAction({
    description: "For the main agent: posts an update into The Search in-space chat (app-change outcomes, GitHub status, answers) so discussion about the app stays in that chat. Pass a dedupeKey to avoid posting the same update twice.",
    request: z.object({
      text: z.string().trim().min(1).max(4000),
      dedupeKey: z.string().trim().min(1).max(80).optional(),
    }),
    response: z.object({ message: chatShape, posted: z.boolean() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const clientId = args.dedupeKey ? `main-agent:${args.dedupeKey}` : null;
      if (clientId) {
        const [existing] = await db.select().from(schema.chatMessages)
          .where(eq(schema.chatMessages.clientId, clientId)).limit(1);
        if (existing) {
          return {
            posted: false,
            message: {
              id: existing.id, role: existing.role, content: existing.content,
              createdAt: existing.createdAt.toISOString(),
            },
          };
        }
      }
      const [row] = await db.insert(schema.chatMessages)
        .values({ role: "assistant", content: args.text, clientId }).returning();
      if (!row) throw new Error("Could not post the update.");
      ctx.invalidateQueries();
      return {
        posted: true,
        message: {
          id: row.id, role: "assistant" as const, content: row.content,
          createdAt: row.createdAt.toISOString(),
        },
      };
    },
  }),

  importAppChatHistory: defineAction({
    description: "One-time: brings the main-chat discussion about The Search app into the in-space chat as a summary message and saves the chat-home and GitHub workflow directives. Idempotent; safe to run once after the build that adds it.",
    request: z.object({}),
    response: z.object({
      imported: z.boolean(), messageId: z.number().nullable(),
      directivesSaved: z.number(),
    }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      const [done] = await db.select().from(schema.meta)
        .where(eq(schema.meta.key, APP_CHAT_IMPORT_KEY)).limit(1);
      if (done) return { imported: false, messageId: null, directivesSaved: 0 };

      const [latest] = await db.select().from(schema.chatMessages)
        .orderBy(desc(schema.chatMessages.id)).limit(1);
      const syncBefore = await loadChatSync(db);
      const caughtUp = syncBefore.throughId >= (latest?.id ?? 0);

      const summary = [
        "Brought over from our main chat — from here on, this is where we talk about The Search and the app itself. Every message you send here syncs directly to me outside the space, so I am always aware of it; you never need to repeat anything in the main chat. App changes and GitHub requests made here get picked up the same way, and I will post the outcome back in this thread.",
        "",
        "**Where things stand**",
        "- **GitHub:** only The Search code goes to [rsharma-git/job-mango-by-muse](https://github.com/rsharma-git/job-mango-by-muse). Both branches exist — `develop` and `main`. Changes land on `develop` first; `main` syncs only when you say so, kept ready for externalizing. No deploying anywhere.",
        "- **Matching:** strict, judged from your Documents, Goals & Preferences, and Online Presence. Platforms, Search, AI, and DevTools are judged by product function — industry does not matter.",
        "- **Pipeline:** New → Application Pending → Applied → Possibilities → Closed. Approving asks whether you have applied. Only you move roles to Closed, with a reason: Withdrawn, Rejected, Filled, Inactive, or Ghosted.",
        "- **Odyssey and AgileEngine** stay in New for now, salary flags noted.",
        "- **Search ground:** your Job Boards Excel portals in Documents widen the search alongside the defaults (general web, Greenhouse, Lever, Ashby, Workday).",
        "- **The space itself:** the tab you were on is saved on the server so returning lands there, and the space follows the theme you selected in the main chat — never the other way around.",
        "",
        "Ask for app changes, search changes, or decisions here.",
      ].join("\n");

      const [row] = await db.insert(schema.chatMessages).values({
        role: "assistant", content: summary, clientId: "app-chat-import-v1",
      }).returning();
      if (!row) throw new Error("Could not import the chat history.");

      const directivesSaved = await saveDirectives(db, [
        {
          category: "management",
          directive: "All chat about The Search and the app itself lives in the in-space Chat tab. Every message there syncs directly to Jarvis outside the space, who records it, acts on app/GitHub requests, and posts outcomes back into the in-space chat — Rahul never has to repeat himself in the main chat.",
        },
        {
          category: "management",
          directive: "GitHub workflow: only The Search space/app code goes to rsharma-git/job-mango-by-muse. Both develop and main branches exist. All changes land on develop first; sync main only when Rahul says so, keeping main ready for externalizing. Do not deploy anywhere.",
        },
      ], row.id);

      // The main agent wrote this summary, so it needs no sync — but only
      // advance the checkpoint if nothing earlier was still pending.
      if (caughtUp) {
        await saveChatSync(db, {
          throughId: row.id,
          syncedAt: new Date().toISOString(),
          summary: "Main-chat app discussion brought into the in-space chat; chat-home and GitHub workflow directives saved.",
        });
      }
      await db.insert(schema.meta)
        .values({ key: APP_CHAT_IMPORT_KEY, value: new Date().toISOString() });
      ctx.invalidateQueries();
      return { imported: true, messageId: row.id, directivesSaved };
    },
  }),

  // -------------------------------------------------------------- goals
  getGoals: defineAction({
    description: "Reads the saved goals and preferences.",
    request: z.object({}),
    response: z.object({ goals: goalsShape }),
    async handler(ctx) {
      const row = await loadGoals(ctx.db<typeof schema>());
      return {
        goals: row
          ? { ...emptyGoals, ...row, updatedAt: iso(row.updatedAt) }
          : { ...emptyGoals, updatedAt: null },
      };
    },
  }),

  saveGoals: defineAction({
    description: "Saves goals and preferences: target roles, locations, companies to avoid, visa, and other constraints.",
    request: z.object({
      targetRoles: z.string().max(1000), seniority: z.string().max(200),
      locations: z.string().max(1000), workTypes: z.string().max(200),
      roleTypes: z.string().max(200),
      targetCompanies: z.string().max(1000), avoidCompanies: z.string().max(1000),
      visaStatus: z.string().max(500), salaryExpectation: z.string().max(200),
      industries: z.string().max(1000), mustHaves: z.string().max(1000),
      dealBreakers: z.string().max(1000), notes: z.string().max(2000),
    }),
    response: z.object({ goals: goalsShape }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const existing = await loadGoals(db);
      const values = { ...args, updatedAt: new Date() };
      if (existing) await db.update(schema.goals).set(values).where(eq(schema.goals.id, 1));
      else await db.insert(schema.goals).values({ id: 1, ...values });
      ctx.invalidateQueries();
      return { goals: { ...args, updatedAt: values.updatedAt.toISOString() } };
    },
  }),

  // -------------------------------------------------------------- documents
  listDocuments: defineAction({
    description: "Lists uploaded documents (metadata and context; full text is fetched per document when opened). Job-portal lists are flagged as search sources with their portal count.",
    request: z.object({}),
    response: z.object({ documents: z.array(docShape) }),
    async handler(ctx) {
      const rows = await ctx.db<typeof schema>().select().from(schema.documents)
        .orderBy(desc(schema.documents.id));
      const portals = parsePortals(rows);
      return {
        documents: rows.map((d) => ({
          id: d.id, kind: d.kind, name: d.name, mime: d.mime, size: d.size,
          hasFile: Boolean(d.blobKey),
          extractedChars: d.extractedText.trim().length, context: d.context,
          includeInResume: d.includeInResume, createdAt: d.createdAt.toISOString(),
          isSearchSource: isSearchSourceDoc(d),
          portalCount: portals.filter((p) => p.docName === d.name).length,
          needsSourceRead: needsSourceRead(d),
        })),
      };
    },
  }),

  getDocumentText: defineAction({
    description: "Returns the full extracted text of one document, fetched when it is opened.",
    request: z.object({ id: z.number().int() }),
    response: z.object({ extractedText: z.string() }),
    async handler(ctx, args) {
      const [row] = await ctx.db<typeof schema>().select().from(schema.documents)
        .where(eq(schema.documents.id, args.id)).limit(1);
      if (!row) throw new Error("Document not found.");
      return { extractedText: row.extractedText };
    },
  }),

  uploadDocument: defineAction({
    description: "Uploads a Resume or Other document with Rahul's context note about it, stores the file, and keeps its extracted text for resume building.",
    request: z.object({
      kind: z.enum(["resume", "other"]),
      name: z.string().trim().min(1).max(200),
      mime: z.string().max(120),
      size: z.number().int().min(0).max(10 * 1024 * 1024),
      dataBase64: z.string().max(14_000_000),
      extractedText: z.string().max(200_000),
      context: z.string().max(2000).optional(),
    }),
    response: z.object({ id: z.number(), extractedChars: z.number() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const binary = atob(args.dataBase64);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
      const safe = args.name.replace(/[^a-zA-Z0-9._-]+/g, "_").slice(0, 80);
      const key = `docs/${Date.now()}-${safe}`;
      await ctx.blobs.put(key, bytes, { contentType: args.mime || "application/octet-stream" });

      let text = args.extractedText.trim();
      if (!text && (args.mime === "image/jpeg" || args.mime === "image/png")) {
        text = await ctx.inference.complete(
          "Transcribe all text visible in this document image exactly, preserving line breaks and section order. Return only the transcription.",
          {
            timeout_secs: 90, schema: z.string(),
            images: [{ dataBase64: args.dataBase64, mimeType: args.mime, filename: args.name }],
          },
        ).then((t) => t.trim()).catch(() => "");
      }

      const [row] = await db.insert(schema.documents).values({
        kind: args.kind, name: args.name, mime: args.mime, size: args.size,
        blobKey: key, extractedText: text.slice(0, 200_000),
        context: (args.context ?? "").trim().slice(0, 2000), includeInResume: true,
      }).returning();
      if (!row) throw new Error("Upload failed to save.");
      ctx.invalidateQueries();
      return { id: row.id, extractedChars: text.length };
    },
  }),

  updateDocument: defineAction({
    description: "Updates a document's type, resume inclusion, extracted text, or Rahul's context note about it.",
    request: z.object({
      id: z.number().int(),
      kind: z.enum(["resume", "other"]).optional(),
      includeInResume: z.boolean().optional(),
      extractedText: z.string().max(200_000).optional(),
      context: z.string().max(2000).optional(),
    }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      const { id, ...patch } = args;
      await ctx.db<typeof schema>().update(schema.documents).set(patch)
        .where(eq(schema.documents.id, id));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  replaceDocument: defineAction({
    description: "Replaces an uploaded document's file with a new version, keeping its type, context note, and resume inclusion; the new file's text is re-read for matching and resume building.",
    request: z.object({
      id: z.number().int(),
      name: z.string().trim().min(1).max(200),
      mime: z.string().max(120),
      size: z.number().int().min(0).max(10 * 1024 * 1024),
      dataBase64: z.string().max(14_000_000),
      extractedText: z.string().max(200_000),
    }),
    response: z.object({ id: z.number(), extractedChars: z.number() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const [row] = await db.select().from(schema.documents)
        .where(eq(schema.documents.id, args.id)).limit(1);
      if (!row) throw new Error("Document not found.");
      const binary = atob(args.dataBase64);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
      const safe = args.name.replace(/[^a-zA-Z0-9._-]+/g, "_").slice(0, 80);
      const key = `docs/${Date.now()}-${safe}`;
      await ctx.blobs.put(key, bytes, { contentType: args.mime || "application/octet-stream" });

      let text = args.extractedText.trim();
      if (!text && (args.mime === "image/jpeg" || args.mime === "image/png")) {
        text = await ctx.inference.complete(
          "Transcribe all text visible in this document image exactly, preserving line breaks and section order. Return only the transcription.",
          {
            timeout_secs: 90, schema: z.string(),
            images: [{ dataBase64: args.dataBase64, mimeType: args.mime, filename: args.name }],
          },
        ).then((t) => t.trim()).catch(() => "");
      }

      await db.update(schema.documents).set({
        name: args.name, mime: args.mime, size: args.size,
        blobKey: key, extractedText: text.slice(0, 200_000),
      }).where(eq(schema.documents.id, args.id));
      if (row.blobKey && row.blobKey !== key) {
        await ctx.blobs.delete(row.blobKey).catch(() => undefined);
      }
      ctx.invalidateQueries();
      return { id: args.id, extractedChars: text.length };
    },
  }),

  deleteDocument: defineAction({
    description: "Deletes an uploaded document and its stored file.",
    request: z.object({ id: z.number().int() }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const [row] = await db.select().from(schema.documents)
        .where(eq(schema.documents.id, args.id)).limit(1);
      if (row?.blobKey) await ctx.blobs.delete(row.blobKey).catch(() => undefined);
      await db.delete(schema.documents).where(eq(schema.documents.id, args.id));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  getDocumentFile: defineAction({
    description: "Returns a viewable URL for an uploaded document file.",
    request: z.object({ id: z.number().int() }),
    response: z.object({ url: z.string().nullable(), mime: z.string(), name: z.string() }),
    async handler(ctx, args) {
      const [row] = await ctx.db<typeof schema>().select().from(schema.documents)
        .where(eq(schema.documents.id, args.id)).limit(1);
      if (!row) throw new Error("Document not found.");
      return {
        url: row.blobKey ? await ctx.blobs.getUrl(row.blobKey) : null,
        mime: row.mime, name: row.name,
      };
    },
  }),

  // -------------------------------------------------------------- online presence
  listOnlinePresence: defineAction({
    description: "Lists Rahul's online presence links (LinkedIn, GitHub, Portfolio, Other) with the text read from each page.",
    request: z.object({}),
    response: z.object({ links: z.array(presenceShape) }),
    async handler(ctx) {
      const rows = await loadPresence(ctx.db<typeof schema>());
      return { links: rows.map(presenceOut) };
    },
  }),

  addOnlinePresence: defineAction({
    description: "Adds an online presence link (LinkedIn, GitHub, Portfolio, or Other) with an optional context note, reads the page, and uses it for building the powerful resume and/or role search matching, per its two separate switches.",
    request: z.object({
      kind: z.enum(["linkedin", "github", "portfolio", "other"]),
      url: z.string().trim().min(4).max(1000),
      context: z.string().max(2000).optional(),
      includeInResume: z.boolean().optional(),
      includeInSearch: z.boolean().optional(),
    }),
    response: z.object({ link: presenceShape }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const url = normalizePresenceUrl(args.url);
      const existing = await loadPresence(db);
      if (existing.some((p) => p.url.replace(/\/+$/, "") === url.replace(/\/+$/, ""))) {
        throw new Error("That link is already in Online Presence.");
      }
      const [row] = await db.insert(schema.onlinePresence).values({
        kind: args.kind, url, context: (args.context ?? "").trim().slice(0, 2000),
        includeInResume: args.includeInResume ?? true,
        includeInSearch: args.includeInSearch ?? true,
      }).returning();
      if (!row) throw new Error("Could not save that link.");
      const refreshed = await startPresenceRead(ctx, row);
      ctx.invalidateQueries();
      return { link: presenceOut(refreshed) };
    },
  }),

  updateOnlinePresence: defineAction({
    description: "Updates an online presence link's type, URL, context note, pasted page text, or its separate switches for use in building the resume and use in role search. Changing the URL re-reads the page.",
    request: z.object({
      id: z.number().int(),
      kind: z.enum(["linkedin", "github", "portfolio", "other"]).optional(),
      url: z.string().trim().min(4).max(1000).optional(),
      context: z.string().max(2000).optional(),
      extractedText: z.string().max(50_000).optional(),
      includeInResume: z.boolean().optional(),
      includeInSearch: z.boolean().optional(),
    }),
    response: z.object({ link: presenceShape }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const [row] = await db.select().from(schema.onlinePresence)
        .where(eq(schema.onlinePresence.id, args.id)).limit(1);
      if (!row) throw new Error("That link could not be found.");
      const patch: Partial<PresenceRow> = { updatedAt: new Date() };
      if (args.kind !== undefined) patch.kind = args.kind;
      if (args.context !== undefined) patch.context = args.context.trim().slice(0, 2000);
      if (args.extractedText !== undefined) patch.extractedText = args.extractedText.slice(0, 50_000);
      if (args.includeInResume !== undefined) patch.includeInResume = args.includeInResume;
      if (args.includeInSearch !== undefined) patch.includeInSearch = args.includeInSearch;
      let urlChanged = false;
      if (args.url !== undefined) {
        const url = normalizePresenceUrl(args.url);
        if (url !== row.url) {
          const existing = await loadPresence(db);
          if (existing.some((p) => p.id !== row.id
            && p.url.replace(/\/+$/, "") === url.replace(/\/+$/, ""))) {
            throw new Error("That link is already in Online Presence.");
          }
          patch.url = url;
          urlChanged = true;
        }
      }
      const [updated] = await db.update(schema.onlinePresence).set(patch)
        .where(eq(schema.onlinePresence.id, args.id)).returning();
      if (!updated) throw new Error("Could not update that link.");
      const finalRow = urlChanged ? await startPresenceRead(ctx, updated) : updated;
      ctx.invalidateQueries();
      return { link: presenceOut(finalRow) };
    },
  }),

  refreshOnlinePresence: defineAction({
    description: "Re-reads an online presence page so the resume builder and search use its latest content.",
    request: z.object({ id: z.number().int() }),
    response: z.object({ link: presenceShape }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const [row] = await db.select().from(schema.onlinePresence)
        .where(eq(schema.onlinePresence.id, args.id)).limit(1);
      if (!row) throw new Error("That link could not be found.");
      const refreshed = await startPresenceRead(ctx, row);
      ctx.invalidateQueries();
      return { link: presenceOut(refreshed) };
    },
  }),

  saveOnlinePresenceText: defineAction({
    description: "Saves the text Jarvis read from an online presence page (called by the background reading task) with a short status sentence.",
    request: z.object({
      id: z.number().int(),
      url: z.string().trim().min(4).max(1000),
      extractedText: z.string().max(50_000),
      fetchStatus: z.string().trim().min(1).max(500),
    }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const [row] = await db.select().from(schema.onlinePresence)
        .where(eq(schema.onlinePresence.id, args.id)).limit(1);
      // The URL must still match, so a stale reading task can never write
      // one profile's text onto a different link.
      if (!row || row.url !== args.url) return { ok: false };
      const now = new Date();
      await db.update(schema.onlinePresence).set({
        // An empty re-read never wipes text Rahul pasted or an earlier good read.
        extractedText: args.extractedText.trim().length >= 40
          ? args.extractedText.trim().slice(0, 50_000)
          : row.extractedText,
        fetchStatus: args.fetchStatus,
        lastFetchedAt: now, updatedAt: now,
      }).where(eq(schema.onlinePresence.id, args.id));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  deleteOnlinePresence: defineAction({
    description: "Removes an online presence link.",
    request: z.object({ id: z.number().int() }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      await ctx.db<typeof schema>().delete(schema.onlinePresence)
        .where(eq(schema.onlinePresence.id, args.id));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  // -------------------------------------------------------------- resumes
  listResumes: defineAction({
    description: "Lists generated resume versions, newest first.",
    request: z.object({}),
    response: z.object({
      resumes: z.array(z.object({
        id: z.number(), title: z.string(), contentMd: z.string(),
        improvementsMd: z.string(), gapsMd: z.string(),
        isActive: z.boolean(), createdAt: z.string(),
      })),
    }),
    async handler(ctx) {
      const rows = await ctx.db<typeof schema>().select().from(schema.resumes)
        .orderBy(desc(schema.resumes.id));
      return {
        resumes: rows.map((r) => ({
          id: r.id, title: r.title, contentMd: r.contentMd,
          improvementsMd: r.improvementsMd, gapsMd: r.gapsMd,
          isActive: r.isActive, createdAt: r.createdAt.toISOString(),
        })),
      };
    },
  }),

  generateResume: defineAction({
    description: "Generates a powerful ATS-friendly resume from the included documents, online presence links, and goals, with improvement suggestions and gaps.",
    request: z.object({}),
    response: z.object({ id: z.number() }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      const docs = await db.select().from(schema.documents)
        .where(eq(schema.documents.includeInResume, true)).orderBy(asc(schema.documents.id));
      // A job-portal source list feeds role search, not the resume.
      const usable = docs.filter(
        (d) => !isSearchSourceDoc(d)
          && (d.extractedText.trim().length > 40 || d.context.trim().length > 10),
      );
      const presenceRows = (await loadPresence(db)).filter((p) => p.includeInResume);
      const presenceText = presencePromptText(presenceRows, 8000, "resume");
      const presenceUsable = presenceRows.some(
        (p) => p.extractedText.trim().length > 40 || p.context.trim().length > 10,
      );
      if (!usable.length && !presenceUsable) {
        throw new Error("Nothing to build from yet. Upload a resume or document in Documents, or add a profile link in Online Presence, first.");
      }
      const goalsRow = await loadGoals(db);
      const [latestAnalysis] = await db.select().from(schema.resumeAnalyses)
        .orderBy(desc(schema.resumeAnalyses.id)).limit(1);
      let budget = 26_000;
      const parts: string[] = [];
      for (const d of usable) {
        const context = d.context.trim();
        const slice = d.extractedText.slice(0, budget);
        budget -= slice.length;
        parts.push(
          `### Document: ${d.name} (${d.kind})` +
            (context ? `\nRahul's context for this document: ${context}` : "") +
            `\n${slice}`,
        );
        if (budget <= 0) break;
      }
      const out = await ctx.inference.complete(
        [
          `Build a powerful, ATS-friendly resume for Rahul from his documents, tailored to his goals.`,
          `\nGoals & preferences:\n${goalsText(goalsRow ?? emptyGoals)}`,
          latestAnalysis
            ? `\nLatest resume analysis (overall ${latestAnalysis.overallScore}/100) — apply its priority fixes and address its weaknesses wherever the documents support it, without inventing facts:\n${latestAnalysis.priorityFixesMd.slice(0, 2000)}\nWeaknesses noted:\n${latestAnalysis.improvementsMd.slice(0, 1500)}`
            : "",
          parts.length ? `\nDocuments:\n${parts.join("\n\n")}` : "",
          presenceText
            ? `\nOnline Presence (Rahul's own profile links and the text read from them):\n${presenceText}`
            : "",
          `\nRules: use ONLY facts present in the documents, the online presence text, or Rahul's context notes for them — never invent employers, dates, titles, metrics, or skills. A context note may explain what a document or link is, how recent or relevant it is, what to emphasize or play down, or correct something in it; follow it, and where it corrects the source, prefer the context note. Merge duplicates, resolve conflicts by preferring the most recent/detailed source and note conflicts in gaps. Strong action verbs, quantified impact where the sources support it, keywords aligned to the target roles. resumeMarkdown structure: name, headline, contact line, Summary, Core Skills, Experience (role, company, dates, bullets), Projects if present, Education, Certifications if present. The contact line includes every Online Presence link exactly as given, labelled (e.g. "LinkedIn: https://… · GitHub: https://… · Portfolio: https://…"), plus email/phone/location only if present in the sources. Draw on the online presence where it adds proof the documents lack — GitHub projects and languages, portfolio work, LinkedIn headline or roles — but do not copy profile marketing language verbatim or pad the resume with repository trivia. improvements: concrete edits that would strengthen it further. gaps: missing details worth adding (metrics, dates, links) and any conflicts found, including anything an online profile shows that the documents contradict or leave stale.`,
        ].join("\n"),
        {
          timeout_secs: 180,
          schema: z.object({
            title: z.string(), resumeMarkdown: z.string(),
            improvements: z.array(z.string()).max(12), gaps: z.array(z.string()).max(12),
          }),
        },
      );
      await db.update(schema.resumes).set({ isActive: false });
      const [row] = await db.insert(schema.resumes).values({
        title: out.title.slice(0, 160) || "Powerful resume",
        contentMd: out.resumeMarkdown,
        improvementsMd: out.improvements.map((i) => `- ${i}`).join("\n"),
        gapsMd: out.gaps.map((g) => `- ${g}`).join("\n"),
        isActive: true,
      }).returning();
      if (!row) throw new Error("Resume failed to save.");
      ctx.invalidateQueries();
      return { id: row.id };
    },
  }),

  setActiveResume: defineAction({
    description: "Marks a resume version as the active one used for matching.",
    request: z.object({ id: z.number().int() }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      await db.update(schema.resumes).set({ isActive: false });
      await db.update(schema.resumes).set({ isActive: true })
        .where(eq(schema.resumes.id, args.id));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  deleteResume: defineAction({
    description: "Deletes a generated resume version.",
    request: z.object({ id: z.number().int() }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      await ctx.db<typeof schema>().delete(schema.resumes)
        .where(eq(schema.resumes.id, args.id));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  // -------------------------------------------------------------- resume analysis
  listResumeAnalyses: defineAction({
    description: "Lists saved resume analyses, newest first, with scores and priority fixes.",
    request: z.object({}),
    response: z.object({ analyses: z.array(analysisShape) }),
    async handler(ctx) {
      const rows = await ctx.db<typeof schema>().select().from(schema.resumeAnalyses)
        .orderBy(desc(schema.resumeAnalyses.id)).limit(20);
      return { analyses: rows.map(analysisOut) };
    },
  }),

  analyzeResume: defineAction({
    description: "Analyzes an uploaded resume (or all included resumes) against Goals & Preferences: overall, ATS, impact, clarity, and goal-fit scores with strengths, weaknesses, missing keywords, and priority fixes.",
    request: z.object({ documentId: z.number().int().optional() }),
    response: z.object({ analysis: analysisShape }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const allDocs = await db.select().from(schema.documents)
        .orderBy(asc(schema.documents.id));
      const readable = (d: (typeof allDocs)[number]) => d.extractedText.trim().length > 40;

      let targets: typeof allDocs;
      if (args.documentId !== undefined) {
        const doc = allDocs.find((d) => d.id === args.documentId);
        if (!doc) throw new Error("That document could not be found.");
        if (!readable(doc)) {
          throw new Error(`No readable text in ${doc.name} yet. Open it and paste the resume text, then analyze again.`);
        }
        targets = [doc];
      } else {
        targets = allDocs.filter((d) => d.kind === "resume" && d.includeInResume && readable(d));
        if (!targets.length) {
          targets = allDocs.filter((d) => d.includeInResume && readable(d));
        }
        if (!targets.length) {
          throw new Error("No resume to analyze yet. Upload a document as Resume with readable text, ticked “Use In Resume”, then analyze.");
        }
      }
      const targetIds = new Set(targets.map((d) => d.id));
      const supporting = allDocs.filter(
        (d) => !targetIds.has(d.id) && d.includeInResume && !isSearchSourceDoc(d)
          && (readable(d) || d.context.trim().length > 10),
      );

      const goalsRow = await loadGoals(db);
      const goals = goalsRow ?? emptyGoals;
      const goalsSet = hasGoals(goals);
      const goalsSnapshot = goalsSet ? goalsText(goals) : "";

      const perDocBudget = Math.ceil(16_000 / targets.length);
      const parts: string[] = [];
      for (const d of targets) {
        const slice = d.extractedText.slice(0, perDocBudget);
        const truncated = slice.length < d.extractedText.length;
        parts.push(
          `### Resume Document: ${d.name}` +
            (d.context.trim() ? `\nRahul's context for this document: ${d.context.trim()}` : "") +
            `\n${slice}` +
            (truncated ? "\n[Resume text truncated here for analysis length — the document continues.]" : ""),
        );
      }
      let supportBudget = 3_000;
      const supportParts: string[] = [];
      for (const d of supporting) {
        const slice = d.extractedText.slice(0, supportBudget);
        supportBudget -= slice.length;
        supportParts.push(
          `### Supporting Document: ${d.name} (${d.kind})` +
            (d.context.trim() ? `\nRahul's context for this document: ${d.context.trim()}` : "") +
            (slice.trim() ? `\n${slice}` : ""),
        );
        if (supportBudget <= 0) break;
      }
      const presenceText = presencePromptText(await loadPresence(db), 3000, "resume");
      if (presenceText) supportParts.push(presenceText);

      const score = z.number().int().min(0).max(100);
      const out = await ctx.inference.complete(
        [
          `Analyze Rahul's resume${targets.length > 1 ? "s" : ""} like a sharp hiring manager and resume coach. This is an analysis only — do not rewrite the whole resume.`,
          goalsSet
            ? `\nHis Goals & Preferences — judge the resume against these throughout, especially goalAlignment and goalFitScore:\n${goalsSnapshot}`
            : `\nHis Goals & Preferences are not set yet. Set goalFitScore to null, and in goalAlignment say plainly that goal fit cannot be judged until he fills in Goals & Preferences (target roles above all), then note what a reader can still infer about the roles this resume seems aimed at.`,
          `\nResume to analyze:\n${parts.join("\n\n")}`,
          supportParts.length
            ? `\nOther documents and online presence he provided (use these only to spot experience, skills, or proof points that exist but are missing or underplayed in the resume, and to flag profile links missing from the resume's contact line — never treat them as part of the resume itself):\n${supportParts.join("\n\n")}`
            : "",
          `\nHow to judge:
- Scores 0-100, calibrated honestly: most solid resumes land 60-85 overall; reserve 90+ for genuinely exceptional. overallScore weighs the rest. atsScore: parseability from the text as extracted (standard section headings, contact details, dates, no reliance on tables/graphics/columns, keyword coverage). impactScore: quantified results, scope, ownership, strong verbs vs duty lists. clarityScore: structure, length, scannability, consistency, typos or vagueness. goalFitScore: how well this resume, as written, sells him for the target roles, seniority, industries, locations, work type and role type in his goals (empty Work/Role Type selection means all options are acceptable — do not penalize for that); flag anything in the resume that clashes with must-haves, deal-breakers, companies to avoid, or visa notes.
- summary: 2-4 sentences, direct verdict plus the single biggest lever.
- strengths / improvements: specific, evidence-based, quote or paraphrase short fragments from the resume so he can find them. improvements are the weaknesses, each with why it hurts.
- atsIssues: concrete parsing/keyword risks found in this text; if none, say so in one item.
- goalAlignment: point-by-point against his goals — what already lines up, what is missing or undersold for the target roles/seniority, and anything to remove or reframe. If goals are unset, follow the instruction above instead.
- missingKeywords: terms a recruiter or ATS would search for his target roles that are absent from the resume. Only suggest keywords his documents plausibly support; never tell him to claim skills he does not show. Empty array if none.
- priorityFixes: the 3-6 highest-leverage edits, in order, each starting with a short bold title, then what to change and a concrete example rewrite using ONLY facts in the documents (use a bracketed placeholder like [X%] where a metric is needed but unknown — never invent numbers, employers, dates, or skills).
- A context note may explain recency, relevance, or correct the document; respect it and prefer it where it conflicts with the document text. Note any conflicts or stale details you spot.
- If a resume ends with a "[Resume text truncated here for analysis length]" marker, the document itself continues: do not treat the abrupt ending, or later sections you cannot see (such as Education), as flaws, and do not claim the file is incomplete.
- Be direct and useful, not flattering. No generic advice that could apply to any resume. Keep every list item to 1-2 sentences (priorityFixes may run to 3 with the example); fewer, sharper points beat exhaustive ones.`,
        ].filter(Boolean).join("\n"),
        {
          timeout_secs: 180,
          schema: z.object({
            overallScore: score, atsScore: score, impactScore: score,
            clarityScore: score, goalFitScore: score.nullable(),
            summary: z.string(),
            strengths: z.array(z.string()).max(6),
            improvements: z.array(z.string()).max(6),
            atsIssues: z.array(z.string()).max(5),
            goalAlignment: z.array(z.string()).max(6),
            missingKeywords: z.array(z.string()).max(12),
            priorityFixes: z.array(z.string()).max(5),
          }),
        },
      ).catch(() => {
        throw new Error("The analysis timed out or hit a snag. Try again, or analyze one resume at a time from its card above.");
      });

      const bullets = (items: string[]) => items.map((i) => `- ${i}`).join("\n");
      const [row] = await db.insert(schema.resumeAnalyses).values({
        documentId: targets.length === 1 ? (targets[0]?.id ?? null) : null,
        sourceLabel: targets.map((d) => d.name).join(", ").slice(0, 300),
        overallScore: out.overallScore, atsScore: out.atsScore,
        impactScore: out.impactScore, clarityScore: out.clarityScore,
        goalFitScore: goalsSet ? out.goalFitScore : null,
        summary: out.summary.slice(0, 2000),
        strengthsMd: bullets(out.strengths),
        improvementsMd: bullets(out.improvements),
        atsMd: bullets(out.atsIssues),
        goalAlignmentMd: bullets(out.goalAlignment),
        missingKeywords: out.missingKeywords.map((k) => k.trim()).filter(Boolean).join("\n"),
        priorityFixesMd: out.priorityFixes.map((f, i) => `${i + 1}. ${f}`).join("\n"),
        goalsSnapshot,
      }).returning();
      if (!row) throw new Error("Analysis failed to save.");
      ctx.invalidateQueries();
      return { analysis: analysisOut(row) };
    },
  }),

  deleteResumeAnalysis: defineAction({
    description: "Deletes a saved resume analysis.",
    request: z.object({ id: z.number().int() }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      await ctx.db<typeof schema>().delete(schema.resumeAnalyses)
        .where(eq(schema.resumeAnalyses.id, args.id));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  // -------------------------------------------------------------- opportunities
  listOpportunities: defineAction({
    description: "Lists all tracked opportunities across New, Application Pending (approved, not yet applied), Applied, Possibilities, and Closed.",
    request: z.object({}),
    response: z.object({ opportunities: z.array(oppShape) }),
    async handler(ctx) {
      const rows = await ctx.db<typeof schema>().select().from(schema.opportunities)
        .orderBy(desc(schema.opportunities.foundAt)).limit(400);
      return { opportunities: rows.map(oppOut) };
    },
  }),

  addOpportunity: defineAction({
    description: "Manually adds an opportunity with its posting link.",
    request: z.object({
      title: z.string().trim().min(1).max(200),
      company: z.string().trim().max(120),
      location: z.string().trim().max(120),
      url: z.string().trim().min(4).max(1000),
      notes: z.string().max(1000),
      status: z.enum(["new", "approved", "applied", "possibility"]),
    }),
    response: z.object({ id: z.number() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const [dupe] = await db.select().from(schema.opportunities)
        .where(eq(schema.opportunities.url, args.url)).limit(1);
      if (dupe) throw new Error("That link is already tracked in Opportunities.");
      const [row] = await db.insert(schema.opportunities).values({
        title: args.title, company: args.company, location: args.location, url: args.url,
        notes: args.notes, status: args.status, source: "Added by you",
        appliedAt: args.status === "applied" ? new Date() : null,
      }).returning();
      if (!row) throw new Error("Could not add that opportunity.");
      ctx.invalidateQueries();
      return { id: row.id };
    },
  }),

  updateOpportunity: defineAction({
    description: "Moves an opportunity between sections at Rahul's direction (approve into Application Pending, mark Applied with the application date tracked, interviewing, reopen, or Closed with one of Withdrawn/Rejected/Filled/Inactive/Ghosted — Rejecting a role closes it as Rejected) or updates its notes. Closing without a Closed Reason is refused.",
    request: z.object({
      id: z.number().int(),
      status: z.enum(["new", "approved", "applied", "possibility", "closed"]).optional(),
      closedReason: closeReasonSchema.nullable().optional(),
      notes: z.string().max(2000).optional(),
    }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const [row] = await db.select().from(schema.opportunities)
        .where(eq(schema.opportunities.id, args.id)).limit(1);
      if (!row) throw new Error("Opportunity not found.");
      if (args.status === "closed" && !args.closedReason) {
        throw new Error(
          "Choose a Closed Reason: Withdrawn, Rejected, Filled, Inactive, Or Ghosted.");
      }
      const patch: Partial<OppRow> = { updatedAt: new Date() };
      if (args.status) {
        patch.status = args.status;
        if (args.status === "applied" && !row.appliedAt) patch.appliedAt = new Date();
        // Moving back before applying (New / Application Pending) clears
        // the tracked application date; Applied, Possibilities, and
        // Closed keep it as history.
        if (args.status === "new" || args.status === "approved") patch.appliedAt = null;
        // A reason lives only on a Closed role; reopening clears it.
        patch.closedReason = args.status === "closed" ? args.closedReason : null;
      } else if (args.closedReason !== undefined && row.status === "closed") {
        // Changing the reason on an already-Closed role.
        if (!args.closedReason) {
          throw new Error(
            "Choose a Closed Reason: Withdrawn, Rejected, Filled, Inactive, Or Ghosted.");
        }
        patch.closedReason = args.closedReason;
      }
      if (args.notes !== undefined) patch.notes = args.notes;
      await db.update(schema.opportunities).set(patch)
        .where(eq(schema.opportunities.id, args.id));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),
  deleteOpportunity: defineAction({
    description: "Permanently deletes an opportunity record.",
    request: z.object({ id: z.number().int() }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      await ctx.db<typeof schema>().delete(schema.opportunities)
        .where(eq(schema.opportunities.id, args.id));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  // -------------------------------------------------------------- tasks
  getSearchCoverage: defineAction({
    description: "Explains where roles are searched: the default sources, every target role/location/product function read from Goals & Preferences (industry does not matter), and the job portals read from source lists in Documents.",
    request: z.object({}),
    response: z.object({
      defaultHosts: z.array(z.string()),
      titles: z.array(z.string()), domains: z.array(z.string()),
      locations: z.array(z.string()), locationExclusions: z.array(z.string()),
      alternateIndustries: z.array(z.string()),
      queryCount: z.number(),
      matchThreshold: z.number(),
      salaryFloor: z.number().nullable(),
      profile: z.object({
        resumeCount: z.number(), supportingCount: z.number(),
        presenceCount: z.number(), hasGeneratedResume: z.boolean(),
      }),
      directives: z.array(z.object({
        id: z.number(), category: z.string(), directive: z.string(),
        createdAt: z.string(),
      })),
      sourceDocs: z.array(z.object({
        id: z.number(), name: z.string(), mime: z.string(),
        hasFile: z.boolean(), extractedChars: z.number(),
        portalCount: z.number(), needsSourceRead: z.boolean(),
      })),
      portals: z.array(z.object({
        name: z.string(), url: z.string(), host: z.string(),
        categories: z.array(z.string()), docName: z.string(),
      })),
    }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      const goals = (await loadGoals(db)) ?? emptyGoals;
      const parsed = parseGoalsForSearch(goals);
      const { sourceDocs, portals } = await loadSearchSources(db);
      const profile = await buildMatchProfile(db);
      const directives = await loadDirectives(db);
      return {
        defaultHosts: DEFAULT_ATS_HOSTS,
        titles: parsed.titles, domains: parsed.domains,
        locations: parsed.locations,
        locationExclusions: parsed.locationExclusions,
        alternateIndustries: parsed.alternateIndustries,
        queryCount: buildSearchQueries(goals, parsed, portals, "").length,
        matchThreshold: MATCH_THRESHOLD,
        salaryFloor: salaryFloor(goals),
        profile: {
          resumeCount: profile.resumeCount,
          supportingCount: profile.supportingCount,
          presenceCount: profile.presenceCount,
          hasGeneratedResume: profile.hasGeneratedResume,
        },
        directives: directives.map((d) => ({
          id: d.id, category: d.category, directive: d.directive,
          createdAt: d.createdAt.toISOString(),
        })),
        sourceDocs: sourceDocs.map((d) => ({
          id: d.id, name: d.name, mime: d.mime, hasFile: Boolean(d.blobKey),
          extractedChars: d.extractedText.trim().length,
          portalCount: portals.filter((p) => p.docName === d.name).length,
          needsSourceRead: needsSourceRead(d),
        })),
        portals: portals.slice(0, 300),
      };
    },
  }),

  listTasks: defineAction({
    description: "Lists search-agent tasks and their recent run history.",
    request: z.object({}),
    response: z.object({
      tasks: z.array(taskShape),
      runs: z.array(z.object({
        id: z.number(), taskId: z.number(), startedAt: z.string(),
        status: z.string(), summary: z.string(), addedCount: z.number(),
      })),
    }),
    async handler(ctx) {
      await ensureSeeded(ctx);
      const db = ctx.db<typeof schema>();
      const taskRows = await db.select().from(schema.tasks).orderBy(asc(schema.tasks.id));
      const runRows = await db.select().from(schema.taskRuns)
        .orderBy(desc(schema.taskRuns.id)).limit(30);
      return {
        tasks: taskRows.map(taskOut),
        runs: runRows.map((r) => ({
          id: r.id, taskId: r.taskId, startedAt: r.startedAt.toISOString(),
          status: r.status, summary: r.summary, addedCount: r.addedCount,
        })),
      };
    },
  }),

  createTask: defineAction({
    description: "Creates a search-agent task with a frequency of every 6 hours, daily, or weekly; daily tasks can carry a chosen daily run time in Rahul's time zone.",
    request: z.object({
      title: z.string().trim().min(1).max(120),
      instructions: z.string().max(1000),
      frequency: z.enum(["6h", "daily", "weekly"]),
      runTime: runTimeSchema.optional(),
      runTimezone: z.string().min(1).max(64).optional(),
    }),
    response: z.object({ id: z.number() }),
    async handler(ctx, args) {
      if (args.runTimezone && !isValidTimeZone(args.runTimezone)) {
        throw new Error("That time zone could not be recognized.");
      }
      const runTime = args.runTime ?? "";
      const runTimezone = args.runTimezone ?? "";
      const [row] = await ctx.db<typeof schema>().insert(schema.tasks).values({
        title: args.title, instructions: args.instructions, frequency: args.frequency,
        runTime, runTimezone,
        enabled: true,
        nextRunAt: nextRun(args.frequency, new Date(), runTime, runTimezone),
        createdBy: "user",
      }).returning();
      if (!row) throw new Error("Could not create that task.");
      ctx.invalidateQueries();
      return { id: row.id };
    },
  }),

  updateTask: defineAction({
    description: "Edits a search-agent task: title, instructions, frequency, the daily run time for daily tasks, or paused/active.",
    request: z.object({
      id: z.number().int(),
      title: z.string().trim().min(1).max(120).optional(),
      instructions: z.string().max(1000).optional(),
      frequency: z.enum(["6h", "daily", "weekly"]).optional(),
      runTime: runTimeSchema.optional(),
      runTimezone: z.string().min(1).max(64).optional(),
      enabled: z.boolean().optional(),
    }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const [row] = await db.select().from(schema.tasks)
        .where(eq(schema.tasks.id, args.id)).limit(1);
      if (!row) throw new Error("Task not found.");
      if (args.runTimezone && !isValidTimeZone(args.runTimezone)) {
        throw new Error("That time zone could not be recognized.");
      }
      const { id, ...patch } = args;
      const set: Partial<TaskRow> = { ...patch };
      const frequency = args.frequency ?? row.frequency;
      const runTime = args.runTime ?? row.runTime;
      const runTimezone = args.runTimezone ?? row.runTimezone;
      // A new frequency or a new daily run time reschedules the next run:
      // daily lands on the next occurrence of the chosen time (today if it
      // is still ahead, otherwise tomorrow).
      if (args.frequency || args.runTime || args.runTimezone) {
        set.nextRunAt = nextRun(frequency, new Date(), runTime, runTimezone);
      } else if (args.enabled === true
        && (!row.nextRunAt || row.nextRunAt.getTime() < Date.now())) {
        set.nextRunAt = nextRun(frequency, new Date(), runTime, runTimezone);
      }
      await db.update(schema.tasks).set(set).where(eq(schema.tasks.id, id));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  deleteTask: defineAction({
    description: "Deletes a search-agent task and its run history.",
    request: z.object({ id: z.number().int() }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      await db.delete(schema.taskRuns).where(eq(schema.taskRuns.taskId, args.id));
      await db.delete(schema.tasks).where(eq(schema.tasks.id, args.id));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  runTaskNow: defineAction({
    description: "Runs a search task immediately and adds matching postings to New Opportunities; it never moves tracked roles to Closed.",
    request: z.object({ id: z.number().int() }),
    response: z.object({ summary: z.string(), added: z.number() }),
    async handler(ctx, args) {
      const [task] = await ctx.db<typeof schema>().select().from(schema.tasks)
        .where(eq(schema.tasks.id, args.id)).limit(1);
      if (!task) throw new Error("Task not found.");
      return runSearchTask(ctx, task);
    },
  }),

  // One-time application of Rahul's 2026-12-14 rules to existing data:
  // restore roles Jarvis had moved to Closed automatically, give every
  // remaining Closed role a valid reason, retire the conflicting strict-
  // domain directive, save the new standing directives, and strip the
  // old "close inactive roles" instruction from search tasks. Idempotent:
  // restored roles carry no auto-close note afterwards, reasons are
  // already valid, and directives dedupe.
  applyUserControlAndIndustryRules: defineAction({
    description: "Applies Rahul's rules to existing data: restores automatically-closed opportunities to New, normalizes Closed Reasons to Withdrawn/Rejected/Filled/Inactive/Ghosted, saves standing directives that only Rahul closes roles and industry does not matter for Platforms/Search/AI/DevTools matching, and removes auto-close instructions from search tasks.",
    request: z.object({}),
    response: z.object({
      summary: z.string(), restored: z.number(), normalized: z.number(),
      directivesSaved: z.number(), tasksUpdated: z.number(),
    }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      await ensureSeeded(ctx);

      // Retire the earlier directive that treated industry/domain as a
      // gate; the directives below supersede it.
      for (const d of await loadDirectives(db)) {
        if (/alternate industries never waive|strict domain match/i.test(d.directive)) {
          await db.update(schema.chatDirectives)
            .set({ status: "superseded", updatedAt: new Date() })
            .where(eq(schema.chatDirectives.id, d.id));
        }
      }
      const directivesSaved = await saveDirectives(db, [
        {
          category: "management",
          directive: "Never move an opportunity to Closed automatically — not on a search run, a recheck, match feedback, or a suspected inactive posting. Only Rahul closes a role: Rejecting it closes it as Rejected, or he Marks Closed in any section and selects a Closed Reason (Withdrawn, Rejected, Filled, Inactive, or Ghosted). Focus on finding matches from his Documents and Goals & Preferences; flag weaker matches in place and leave the decision to him.",
        },
        {
          category: "matching",
          directive: "Industry does not matter: Platforms, Search, AI, and DevTools remain the same in all domains. Judge the product function and the evidence in Rahul's Documents, Goals & Preferences, and Online Presence — never the company's industry or sector. A Platforms/Search/AI/DevTools role in healthcare, retail, finance, trucking, aerospace, automotive, non-profit, or any other industry can match; an unfamiliar industry never rejects a role or lowers its score by itself.",
        },
      ], null);

      // Restore roles closed by automation, identifiable by the notes the
      // old re-screen and inactive check left. Roles Rahul closed himself
      // carry no such note and stay Closed.
      let restored = 0;
      let normalized = 0;
      const closedRows = await db.select().from(schema.opportunities)
        .where(eq(schema.opportunities.status, "closed"));
      for (const o of closedRows) {
        const autoLines = o.notes.split("\n").filter((line) =>
          /^Strict match recheck:/.test(line) || /^Closed as inactive:/.test(line));
        if (autoLines.length) {
          const keptNotes = o.notes.split("\n")
            .filter((line) => !autoLines.includes(line)).join("\n").trim();
          const evidence = autoLines
            .map((line) => line.replace(/^(Strict match recheck|Closed as inactive):\s*/, ""))
            .join(" ");
          await db.update(schema.opportunities).set({
            status: "new",
            closedReason: null,
            notes: [
              keptNotes,
              `Restored To New: Jarvis Had Closed This Automatically; Only You Decide Whether To Reject It Or Mark Closed With A Reason. Previous Note: ${evidence}`,
            ].filter(Boolean).join("\n"),
            updatedAt: new Date(),
          }).where(eq(schema.opportunities.id, o.id));
          restored += 1;
        } else if (!(CLOSE_REASONS as readonly string[]).includes(o.closedReason ?? "")) {
          await db.update(schema.opportunities).set({
            closedReason: "Rejected", updatedAt: new Date(),
          }).where(eq(schema.opportunities.id, o.id));
          normalized += 1;
        }
      }

      // Search tasks must not instruct auto-closing either.
      let tasksUpdated = 0;
      for (const t of await db.select().from(schema.tasks)) {
        let instructions = t.instructions
          .replace(/\s*Also check roles I have not applied to yet and close any that have gone inactive\.?/i, "")
          .replace(/\s*close any that have gone inactive\.?/i, "")
          .trim();
        if (!/do not move any opportunity to closed/i.test(instructions)) {
          instructions = `${instructions} Do not move any opportunity to Closed; only I close roles, by Rejecting them or Marking Closed with a reason. Industry does not matter: Platforms, Search, AI, and DevTools remain the same in all domains.`.trim();
        }
        if (instructions !== t.instructions) {
          await db.update(schema.tasks).set({ instructions: instructions.slice(0, 1000) })
            .where(eq(schema.tasks.id, t.id));
          tasksUpdated += 1;
        }
      }

      ctx.invalidateQueries();
      return {
        summary: `Restored ${restored} automatically-closed ${restored === 1 ? "role" : "roles"} to New for Rahul's decision, normalized ${normalized} Closed ${normalized === 1 ? "Reason" : "Reasons"}, saved ${directivesSaved} standing ${directivesSaved === 1 ? "directive" : "directives"} (only Rahul closes roles; industry does not matter), and updated ${tasksUpdated} search ${tasksUpdated === 1 ? "task" : "tasks"}.`,
        restored, normalized, directivesSaved, tasksUpdated,
      };
    },
  }),
  runDueTasks: defineAction({
    description: "Runs every enabled search task that is due; called on a schedule so 6-hour, daily, and weekly tasks fire on time.",
    request: z.object({}),
    response: z.object({ ran: z.number(), summaries: z.array(z.string()) }),
    async handler(ctx) {
      await ensureSeeded(ctx);
      const db = ctx.db<typeof schema>();
      const now = Date.now();
      const due = (await db.select().from(schema.tasks)
        .where(eq(schema.tasks.enabled, true)))
        .filter((t) => !t.nextRunAt || t.nextRunAt.getTime() <= now)
        .slice(0, 3);
      const summaries: string[] = [];
      for (const task of due) {
        const res = await runSearchTask(ctx, task);
        summaries.push(`${task.title}: ${res.summary}`);
      }
      return { ran: due.length, summaries };
    },
  }),
} satisfies ActionsModule;
