CREATE TABLE resume_analyses (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  document_id INTEGER,
  source_label TEXT NOT NULL DEFAULT '',
  overall_score INTEGER NOT NULL DEFAULT 0,
  ats_score INTEGER NOT NULL DEFAULT 0,
  impact_score INTEGER NOT NULL DEFAULT 0,
  clarity_score INTEGER NOT NULL DEFAULT 0,
  goal_fit_score INTEGER,
  summary TEXT NOT NULL DEFAULT '',
  strengths_md TEXT NOT NULL DEFAULT '',
  improvements_md TEXT NOT NULL DEFAULT '',
  ats_md TEXT NOT NULL DEFAULT '',
  goal_alignment_md TEXT NOT NULL DEFAULT '',
  missing_keywords TEXT NOT NULL DEFAULT '',
  priority_fixes_md TEXT NOT NULL DEFAULT '',
  goals_snapshot TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);
