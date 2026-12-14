DROP TABLE entries;
--> statement-breakpoint
DROP TABLE entry_details;
--> statement-breakpoint
CREATE TABLE meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
--> statement-breakpoint
CREATE TABLE goals (
  id INTEGER PRIMARY KEY,
  target_roles TEXT NOT NULL DEFAULT '',
  seniority TEXT NOT NULL DEFAULT '',
  locations TEXT NOT NULL DEFAULT '',
  work_types TEXT NOT NULL DEFAULT '',
  target_companies TEXT NOT NULL DEFAULT '',
  avoid_companies TEXT NOT NULL DEFAULT '',
  visa_status TEXT NOT NULL DEFAULT '',
  salary_expectation TEXT NOT NULL DEFAULT '',
  industries TEXT NOT NULL DEFAULT '',
  must_haves TEXT NOT NULL DEFAULT '',
  deal_breakers TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  updated_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE TABLE documents (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL DEFAULT 'other',
  name TEXT NOT NULL,
  mime TEXT NOT NULL DEFAULT '',
  size INTEGER NOT NULL DEFAULT 0,
  blob_key TEXT,
  extracted_text TEXT NOT NULL DEFAULT '',
  include_in_resume INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE TABLE resumes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  content_md TEXT NOT NULL,
  improvements_md TEXT NOT NULL DEFAULT '',
  gaps_md TEXT NOT NULL DEFAULT '',
  is_active INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE TABLE opportunities (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  company TEXT NOT NULL DEFAULT '',
  location TEXT NOT NULL DEFAULT '',
  url TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT '',
  salary TEXT NOT NULL DEFAULT '',
  summary TEXT NOT NULL DEFAULT '',
  match_score INTEGER,
  match_reason TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'new',
  closed_reason TEXT,
  notes TEXT NOT NULL DEFAULT '',
  found_at INTEGER NOT NULL,
  applied_at INTEGER,
  updated_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE TABLE tasks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  instructions TEXT NOT NULL DEFAULT '',
  frequency TEXT NOT NULL DEFAULT 'daily',
  enabled INTEGER NOT NULL DEFAULT 1,
  next_run_at INTEGER,
  last_run_at INTEGER,
  last_summary TEXT NOT NULL DEFAULT '',
  created_by TEXT NOT NULL DEFAULT 'user',
  created_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE TABLE task_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id INTEGER NOT NULL,
  started_at INTEGER NOT NULL,
  finished_at INTEGER,
  status TEXT NOT NULL DEFAULT 'running',
  summary TEXT NOT NULL DEFAULT '',
  added_count INTEGER NOT NULL DEFAULT 0
);
--> statement-breakpoint
CREATE TABLE chat_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  role TEXT NOT NULL,
  content TEXT NOT NULL,
  client_id TEXT,
  created_at INTEGER NOT NULL
);
