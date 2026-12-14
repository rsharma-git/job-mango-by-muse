CREATE TABLE chat_directives (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  source_message_id INTEGER,
  category TEXT NOT NULL DEFAULT 'matching',
  directive TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
