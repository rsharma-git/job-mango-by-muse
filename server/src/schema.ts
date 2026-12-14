import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

const ts = (name: string) => integer(name, { mode: "timestamp_ms" });

export const meta = sqliteTable("meta", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
});

export const goals = sqliteTable("goals", {
  id: integer("id").primaryKey(),
  targetRoles: text("target_roles").notNull().default(""),
  seniority: text("seniority").notNull().default(""),
  locations: text("locations").notNull().default(""),
  workTypes: text("work_types").notNull().default(""),
  roleTypes: text("role_types").notNull().default(""),
  targetCompanies: text("target_companies").notNull().default(""),
  avoidCompanies: text("avoid_companies").notNull().default(""),
  visaStatus: text("visa_status").notNull().default(""),
  salaryExpectation: text("salary_expectation").notNull().default(""),
  industries: text("industries").notNull().default(""),
  mustHaves: text("must_haves").notNull().default(""),
  dealBreakers: text("deal_breakers").notNull().default(""),
  notes: text("notes").notNull().default(""),
  updatedAt: ts("updated_at").notNull().$defaultFn(() => new Date()),
});

export const documents = sqliteTable("documents", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  kind: text("kind", { enum: ["resume", "other"] }).notNull().default("other"),
  name: text("name").notNull(),
  mime: text("mime").notNull().default(""),
  size: integer("size").notNull().default(0),
  blobKey: text("blob_key"),
  extractedText: text("extracted_text").notNull().default(""),
  context: text("context").notNull().default(""),
  includeInResume: integer("include_in_resume", { mode: "boolean" }).notNull().default(true),
  createdAt: ts("created_at").notNull().$defaultFn(() => new Date()),
});

export const onlinePresence = sqliteTable("online_presence", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  kind: text("kind", { enum: ["linkedin", "github", "portfolio", "other"] })
    .notNull()
    .default("other"),
  url: text("url").notNull(),
  context: text("context").notNull().default(""),
  extractedText: text("extracted_text").notNull().default(""),
  fetchStatus: text("fetch_status").notNull().default(""),
  // Two independent switches, chosen per link: use it when building the
  // Powerful Resume, and/or use it when searching for and scoring roles.
  includeInResume: integer("include_in_resume", { mode: "boolean" }).notNull().default(true),
  includeInSearch: integer("include_in_search", { mode: "boolean" }).notNull().default(true),
  lastFetchedAt: ts("last_fetched_at"),
  createdAt: ts("created_at").notNull().$defaultFn(() => new Date()),
  updatedAt: ts("updated_at").notNull().$defaultFn(() => new Date()),
});

export const resumes = sqliteTable("resumes", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  title: text("title").notNull(),
  contentMd: text("content_md").notNull(),
  improvementsMd: text("improvements_md").notNull().default(""),
  gapsMd: text("gaps_md").notNull().default(""),
  isActive: integer("is_active", { mode: "boolean" }).notNull().default(false),
  createdAt: ts("created_at").notNull().$defaultFn(() => new Date()),
});

export const resumeAnalyses = sqliteTable("resume_analyses", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  documentId: integer("document_id"),
  sourceLabel: text("source_label").notNull().default(""),
  overallScore: integer("overall_score").notNull().default(0),
  atsScore: integer("ats_score").notNull().default(0),
  impactScore: integer("impact_score").notNull().default(0),
  clarityScore: integer("clarity_score").notNull().default(0),
  goalFitScore: integer("goal_fit_score"),
  summary: text("summary").notNull().default(""),
  strengthsMd: text("strengths_md").notNull().default(""),
  improvementsMd: text("improvements_md").notNull().default(""),
  atsMd: text("ats_md").notNull().default(""),
  goalAlignmentMd: text("goal_alignment_md").notNull().default(""),
  missingKeywords: text("missing_keywords").notNull().default(""),
  priorityFixesMd: text("priority_fixes_md").notNull().default(""),
  goalsSnapshot: text("goals_snapshot").notNull().default(""),
  createdAt: ts("created_at").notNull().$defaultFn(() => new Date()),
});

export const opportunities = sqliteTable("opportunities", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  title: text("title").notNull(),
  company: text("company").notNull().default(""),
  location: text("location").notNull().default(""),
  url: text("url").notNull(),
  source: text("source").notNull().default(""),
  salary: text("salary").notNull().default(""),
  summary: text("summary").notNull().default(""),
  matchScore: integer("match_score"),
  matchReason: text("match_reason").notNull().default(""),
  status: text("status", { enum: ["new", "approved", "applied", "possibility", "closed"] })
    .notNull()
    .default("new"),
  closedReason: text("closed_reason"),
  notes: text("notes").notNull().default(""),
  foundAt: ts("found_at").notNull().$defaultFn(() => new Date()),
  appliedAt: ts("applied_at"),
  updatedAt: ts("updated_at").notNull().$defaultFn(() => new Date()),
});

export const tasks = sqliteTable("tasks", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  title: text("title").notNull(),
  instructions: text("instructions").notNull().default(""),
  frequency: text("frequency", { enum: ["6h", "daily", "weekly"] }).notNull().default("daily"),
  // Daily tasks can carry a chosen time of day ("HH:MM") in Rahul's time
  // zone, set with the Daily Run Time picker. Empty = not chosen yet; the
  // task keeps its existing next-run time until he picks one.
  runTime: text("run_time").notNull().default(""),
  runTimezone: text("run_timezone").notNull().default(""),
  enabled: integer("enabled", { mode: "boolean" }).notNull().default(true),
  nextRunAt: ts("next_run_at"),
  lastRunAt: ts("last_run_at"),
  lastSummary: text("last_summary").notNull().default(""),
  createdBy: text("created_by").notNull().default("user"),
  createdAt: ts("created_at").notNull().$defaultFn(() => new Date()),
});

export const taskRuns = sqliteTable("task_runs", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  taskId: integer("task_id").notNull(),
  startedAt: ts("started_at").notNull().$defaultFn(() => new Date()),
  finishedAt: ts("finished_at"),
  status: text("status").notNull().default("running"),
  summary: text("summary").notNull().default(""),
  addedCount: integer("added_count").notNull().default(0),
});

export const chatMessages = sqliteTable("chat_messages", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  role: text("role", { enum: ["user", "assistant"] }).notNull(),
  content: text("content").notNull(),
  clientId: text("client_id"),
  createdAt: ts("created_at").notNull().$defaultFn(() => new Date()),
});

// Durable instructions Rahul gives in the in-space chat (match-quality
// feedback, preferences, management requests). Future search runs and chat
// replies read the active directives, so feedback changes behavior instead
// of only being acknowledged in the reply. The main-agent sync checkpoint
// lives in meta (chat_sync_v1).
export const chatDirectives = sqliteTable("chat_directives", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  sourceMessageId: integer("source_message_id"),
  category: text("category").notNull().default("matching"),
  directive: text("directive").notNull(),
  status: text("status", { enum: ["active", "superseded"] }).notNull().default("active"),
  createdAt: ts("created_at").notNull().$defaultFn(() => new Date()),
  updatedAt: ts("updated_at").notNull().$defaultFn(() => new Date()),
});
