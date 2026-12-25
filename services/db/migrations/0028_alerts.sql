-- Security alerts on GitHub (Dependabot, code scanning, secret scanning), each
-- with the task it is on (db/src/pivot/alerts.rs).
--
-- Same Data API rules as 0001: CAST(x AS t), no colon before a word.

CREATE TABLE github_alerts (
  workspace_id uuid NOT NULL DEFAULT app_ws() REFERENCES workspaces ON DELETE CASCADE,
  -- "owner/repo", lower case.
  repo text NOT NULL CHECK (length(repo) <= 200),
  kind text NOT NULL CHECK (kind IN ('dependabot', 'code', 'secret')),
  number bigint NOT NULL,
  -- What one task is about: a package, a rule, or one secret.
  what text NOT NULL CHECK (length(what) <= 300),
  state text NOT NULL CHECK (state IN ('open', 'fixed', 'dismissed')),
  -- Why it was dismissed, in GitHub's word for it.
  reason text NOT NULL DEFAULT '' CHECK (length(reason) <= 100),
  url text NOT NULL CHECK (length(url) <= 2000),
  -- Not a foreign key: an alert whose task was deleted doesn't make another,
  -- and a task that is brought back still follows its alerts.
  issue_id uuid NOT NULL,
  PRIMARY KEY (workspace_id, repo, kind, number)
);
CREATE INDEX github_alerts_issue ON github_alerts (workspace_id, issue_id);

GRANT SELECT, INSERT, UPDATE, DELETE ON github_alerts TO pivot_app;
ALTER TABLE github_alerts ENABLE ROW LEVEL SECURITY;
CREATE POLICY ws ON github_alerts USING (workspace_id = app_ws()) WITH CHECK (workspace_id = app_ws());

-- When alerts were last read. NULL: not yet.
ALTER TABLE github_connections ADD COLUMN alerts_at timestamptz;
