ALTER TABLE online_presence ADD COLUMN include_in_search integer DEFAULT 1 NOT NULL;
--> statement-breakpoint
UPDATE online_presence SET include_in_search = include_in_resume;
