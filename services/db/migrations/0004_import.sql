-- Jira import (read-only against Jira; see services/jira).
--
-- external: where an imported row came from, e.g. for an issue
--   {"source": "jira", "site": "https://x.atlassian.net", "id": "10001",
--    "key": "DIN-7", "url": "...", "type": "Task", "status": "In Review",
--    "parentId": "10000", "links": [{"kind": "blocks", "to": "10002"}],
--    "attachments": 2}
-- Imported rows get deterministic ids (UUID v5 of workspace, site and Jira id),
-- so a re-run updates them instead of adding duplicates.
--
-- Same Data API rules as 0001: CAST(x AS t), no colon before a word.

ALTER TABLE projects ADD COLUMN external jsonb;
ALTER TABLE issues ADD COLUMN external jsonb;
ALTER TABLE members ADD COLUMN external jsonb;

CREATE UNIQUE INDEX projects_external ON projects (workspace_id, (external->>'site'), (external->>'id'))
  WHERE external IS NOT NULL;
CREATE INDEX issues_external ON issues (workspace_id, (external->>'id'))
  WHERE external IS NOT NULL;

-- Links between issues (Jira "blocks", "relates to", ...). kind is the
-- outward description, read as "from <kind> to".
CREATE TABLE issue_links (
  workspace_id uuid NOT NULL DEFAULT app_ws(),
  from_id uuid NOT NULL,
  to_id uuid NOT NULL,
  kind text NOT NULL CHECK (length(kind) BETWEEN 1 AND 100),
  PRIMARY KEY (workspace_id, from_id, to_id, kind),
  FOREIGN KEY (workspace_id, from_id) REFERENCES issues (workspace_id, id) ON DELETE CASCADE,
  FOREIGN KEY (workspace_id, to_id) REFERENCES issues (workspace_id, id) ON DELETE CASCADE
);

-- One Jira connection per workspace. secret is the API token sealed with
-- AES-256-GCM (key from Secrets Manager, workspace id as associated data);
-- the database never sees the token in the clear.
CREATE TABLE jira_connections (
  workspace_id uuid PRIMARY KEY DEFAULT app_ws() REFERENCES workspaces ON DELETE CASCADE,
  site text NOT NULL,
  email text NOT NULL,
  secret text NOT NULL,
  -- Who the token signs in as (GET /myself), shown in the UI.
  account jsonb NOT NULL DEFAULT '{}',
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE import_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL DEFAULT app_ws() REFERENCES workspaces ON DELETE CASCADE,
  source text NOT NULL DEFAULT 'jira' CHECK (source IN ('jira')),
  site text NOT NULL,
  projects text[] NOT NULL,
  dry_run boolean NOT NULL,
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'done', 'failed')),
  -- Resume point (phase, project, page token) and the running report.
  cursor jsonb NOT NULL DEFAULT '{}',
  report jsonb NOT NULL DEFAULT '{}',
  error text,
  -- A runner holds the job until then; a second delivery of the same message
  -- skips it.
  lease_until timestamptz,
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz
);
CREATE INDEX import_jobs_ws ON import_jobs (workspace_id, created_at DESC);

CREATE OR REPLACE FUNCTION issue_json(i issues) RETURNS jsonb LANGUAGE sql STABLE AS $$
  SELECT jsonb_build_object(
    'id', i.id, 'projectId', i.project_id, 'key', i.key, 'type', i.type,
    'summary', i.summary, 'description', i.description, 'status', i.status,
    'priority', i.priority, 'assigneeId', i.assignee_id, 'reporterId', i.reporter_id,
    'parentId', i.parent_id, 'sprintId', i.sprint_id, 'points', i.points,
    'labels', to_jsonb(i.labels), 'rank', i.rank,
    'createdAt', iso(i.created_at), 'updatedAt', iso(i.updated_at))
    || CASE WHEN i.external IS NULL THEN '{}' ELSE jsonb_build_object('external', jsonb_build_object(
      'source', i.external->'source', 'key', i.external->'key', 'url', i.external->'url',
      'attachments', COALESCE(i.external->'attachments', '0'))) END
$$;

GRANT SELECT, INSERT, UPDATE, DELETE ON issue_links, jira_connections, import_jobs TO relay_app;

ALTER TABLE issue_links ENABLE ROW LEVEL SECURITY;
CREATE POLICY ws ON issue_links USING (workspace_id = app_ws()) WITH CHECK (workspace_id = app_ws());

ALTER TABLE jira_connections ENABLE ROW LEVEL SECURITY;
CREATE POLICY ws ON jira_connections USING (workspace_id = app_ws()) WITH CHECK (workspace_id = app_ws());

ALTER TABLE import_jobs ENABLE ROW LEVEL SECURITY;
CREATE POLICY ws ON import_jobs USING (workspace_id = app_ws()) WITH CHECK (workspace_id = app_ws());
