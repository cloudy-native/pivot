-- Import modes. 'update' (the default, and what every earlier job did) adds
-- new Jira issues and refreshes what earlier imports brought in. 'fresh'
-- first deletes what earlier imports brought in from the chosen Jira
-- projects (and anything inside those projects), then imports again.
--
-- Same Data API rules as 0001: CAST(x AS t), no colon before a word.

ALTER TABLE import_jobs ADD COLUMN mode text NOT NULL DEFAULT 'update'
  CHECK (mode IN ('update', 'fresh'));
