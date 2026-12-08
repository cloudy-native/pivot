-- Core issue model. Every row carries workspace_id; row-level security keeps
-- request traffic (role relay_app) inside the workspace named by the
-- transaction-local setting app.ws. Composite foreign keys keep references
-- inside one workspace too.
--
-- Runs through the RDS Data API, which binds colon-prefixed parameters: write
-- casts as CAST(x AS t), never with a double colon, and never put a colon
-- right before a word anywhere in this file (a test enforces it).

CREATE EXTENSION IF NOT EXISTS vector;

CREATE FUNCTION app_ws() RETURNS uuid LANGUAGE sql STABLE AS $$
  SELECT CAST(NULLIF(current_setting('app.ws', true), '') AS uuid)
$$;

-- ISO-8601 UTC with milliseconds, the shape the SPA writes.
CREATE FUNCTION iso(t timestamptz) RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT (to_jsonb(date_trunc('milliseconds', t) AT TIME ZONE 'UTC') #>> '{}') || 'Z'
$$;

CREATE TABLE workspaces (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  -- Cognito sub of the owner. One personal workspace per user for now.
  owner_sub text NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE members (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL DEFAULT app_ws() REFERENCES workspaces ON DELETE CASCADE,
  -- NULL for demo people who cannot sign in.
  sub text,
  email text,
  name text NOT NULL,
  initials text NOT NULL,
  color text NOT NULL,
  UNIQUE (workspace_id, id),
  UNIQUE (workspace_id, sub)
);

CREATE TABLE projects (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL DEFAULT app_ws() REFERENCES workspaces ON DELETE CASCADE,
  key text NOT NULL CHECK (key ~ '^[A-Z][A-Z0-9]{1,9}$'),
  name text NOT NULL,
  next_number integer NOT NULL DEFAULT 1,
  UNIQUE (workspace_id, id),
  UNIQUE (workspace_id, key)
);

CREATE TABLE sprints (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL DEFAULT app_ws(),
  project_id uuid NOT NULL,
  name text NOT NULL,
  goal text NOT NULL DEFAULT '',
  state text NOT NULL CHECK (state IN ('closed', 'active', 'future')),
  start_at timestamptz,
  end_at timestamptz,
  ord integer NOT NULL DEFAULT 0,
  UNIQUE (workspace_id, id),
  FOREIGN KEY (workspace_id, project_id) REFERENCES projects (workspace_id, id) ON DELETE CASCADE
);

CREATE TABLE issues (
  -- Client-generated (optimistic create), so no default.
  id uuid PRIMARY KEY,
  workspace_id uuid NOT NULL DEFAULT app_ws(),
  project_id uuid NOT NULL,
  key text NOT NULL,
  type text NOT NULL CHECK (type IN ('epic', 'story', 'task', 'bug')),
  summary text NOT NULL CHECK (length(summary) BETWEEN 1 AND 500),
  description text NOT NULL DEFAULT '' CHECK (length(description) <= 100000),
  status text NOT NULL CHECK (status IN ('todo', 'in_progress', 'in_review', 'done')),
  priority text NOT NULL CHECK (priority IN ('highest', 'high', 'medium', 'low', 'lowest')),
  assignee_id uuid,
  reporter_id uuid NOT NULL,
  epic_id uuid,
  sprint_id uuid,
  points numeric CHECK (points >= 0 AND points <= 1000),
  labels text[] NOT NULL DEFAULT '{}',
  rank double precision NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, id),
  UNIQUE (project_id, key),
  FOREIGN KEY (workspace_id, project_id) REFERENCES projects (workspace_id, id) ON DELETE CASCADE,
  FOREIGN KEY (workspace_id, assignee_id) REFERENCES members (workspace_id, id) ON DELETE SET NULL (assignee_id),
  FOREIGN KEY (workspace_id, reporter_id) REFERENCES members (workspace_id, id),
  FOREIGN KEY (workspace_id, epic_id) REFERENCES issues (workspace_id, id) ON DELETE SET NULL (epic_id),
  FOREIGN KEY (workspace_id, sprint_id) REFERENCES sprints (workspace_id, id) ON DELETE SET NULL (sprint_id)
);

CREATE TABLE comments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL DEFAULT app_ws(),
  issue_id uuid NOT NULL,
  author_id uuid NOT NULL,
  body text NOT NULL CHECK (length(body) BETWEEN 1 AND 20000),
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (workspace_id, issue_id) REFERENCES issues (workspace_id, id) ON DELETE CASCADE,
  FOREIGN KEY (workspace_id, author_id) REFERENCES members (workspace_id, id)
);
CREATE INDEX comments_issue ON comments (workspace_id, issue_id, created_at);

-- JSON shapes the SPA's Repository interface expects (web/src/data/types.ts).
CREATE FUNCTION member_json(m members) RETURNS jsonb LANGUAGE sql STABLE AS $$
  SELECT jsonb_build_object('id', m.id, 'name', m.name, 'initials', m.initials, 'color', m.color)
$$;

CREATE FUNCTION project_json(p projects) RETURNS jsonb LANGUAGE sql STABLE AS $$
  SELECT jsonb_build_object('id', p.id, 'key', p.key, 'name', p.name, 'nextNumber', p.next_number)
$$;

CREATE FUNCTION sprint_json(s sprints) RETURNS jsonb LANGUAGE sql STABLE AS $$
  SELECT jsonb_build_object(
    'id', s.id, 'projectId', s.project_id, 'name', s.name, 'goal', s.goal, 'state', s.state,
    'start', iso(s.start_at), 'end', iso(s.end_at), 'order', s.ord)
$$;

CREATE FUNCTION issue_json(i issues) RETURNS jsonb LANGUAGE sql STABLE AS $$
  SELECT jsonb_build_object(
    'id', i.id, 'projectId', i.project_id, 'key', i.key, 'type', i.type,
    'summary', i.summary, 'description', i.description, 'status', i.status,
    'priority', i.priority, 'assigneeId', i.assignee_id, 'reporterId', i.reporter_id,
    'epicId', i.epic_id, 'sprintId', i.sprint_id, 'points', i.points,
    'labels', to_jsonb(i.labels), 'rank', i.rank,
    'createdAt', iso(i.created_at), 'updatedAt', iso(i.updated_at))
$$;

CREATE FUNCTION comment_json(c comments) RETURNS jsonb LANGUAGE sql STABLE AS $$
  SELECT jsonb_build_object(
    'id', c.id, 'issueId', c.issue_id, 'authorId', c.author_id, 'body', c.body,
    'createdAt', iso(c.created_at))
$$;

-- Request role. The admin user (table owner) bypasses RLS: it only runs
-- migrations, sign-up provisioning and demo seeding.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'relay_app') THEN
    CREATE ROLE relay_app NOLOGIN;
  END IF;
END
$$;
GRANT relay_app TO CURRENT_USER;
GRANT USAGE ON SCHEMA public TO relay_app;
GRANT SELECT ON workspaces TO relay_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON members, projects, sprints, issues, comments TO relay_app;

ALTER TABLE workspaces ENABLE ROW LEVEL SECURITY;
CREATE POLICY ws ON workspaces USING (id = app_ws());

ALTER TABLE members ENABLE ROW LEVEL SECURITY;
CREATE POLICY ws ON members USING (workspace_id = app_ws()) WITH CHECK (workspace_id = app_ws());

ALTER TABLE projects ENABLE ROW LEVEL SECURITY;
CREATE POLICY ws ON projects USING (workspace_id = app_ws()) WITH CHECK (workspace_id = app_ws());

ALTER TABLE sprints ENABLE ROW LEVEL SECURITY;
CREATE POLICY ws ON sprints USING (workspace_id = app_ws()) WITH CHECK (workspace_id = app_ws());

ALTER TABLE issues ENABLE ROW LEVEL SECURITY;
CREATE POLICY ws ON issues USING (workspace_id = app_ws()) WITH CHECK (workspace_id = app_ws());

ALTER TABLE comments ENABLE ROW LEVEL SECURITY;
CREATE POLICY ws ON comments USING (workspace_id = app_ws()) WITH CHECK (workspace_id = app_ws());
