-- GitHub, read-only (services/github): how pull requests stand, on the tasks
-- they belong to.
--
-- Same Data API rules as 0001: CAST(x AS t), no colon before a word.

-- One connection per workspace: a GitHub App of its own. secret holds the
-- app's private key and webhook secret, sealed like jira_connections.secret.
CREATE TABLE github_connections (
  workspace_id uuid PRIMARY KEY DEFAULT app_ws() REFERENCES workspaces ON DELETE CASCADE,
  app_id bigint NOT NULL,
  slug text NOT NULL,
  -- The account the app is on, a person or an organization.
  owner text NOT NULL,
  -- Whose pull requests to show in Needs you. The owner, unless that is an organization.
  login text NOT NULL,
  secret text NOT NULL,
  -- In the webhook's address.
  hook uuid NOT NULL,
  installed boolean NOT NULL DEFAULT false,
  -- NULL until the first read, which fills in what already happened and moves nothing.
  read_at timestamptz,
  error text,
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- What GitHub said last, for pull requests that are on a task or wait for the
-- human. A copy: it can be read again, so its changes stay out of the history.
CREATE TABLE github_prs (
  workspace_id uuid NOT NULL DEFAULT app_ws() REFERENCES workspaces ON DELETE CASCADE,
  -- "owner/repo/pull/12", lower case (pr_ref).
  ref text NOT NULL CHECK (length(ref) <= 300),
  url text NOT NULL,
  title text NOT NULL DEFAULT '',
  -- unseen: the app can't read it.
  state text NOT NULL CHECK (state IN ('draft', 'open', 'merged', 'closed', 'unseen')),
  checks text NOT NULL DEFAULT 'none' CHECK (checks IN ('none', 'running', 'passed', 'failed')),
  -- It is the human's turn: to review it, or to merge it.
  waits boolean NOT NULL DEFAULT false,
  merged_at timestamptz,
  -- Its merge has moved the tasks it moves. Once: a task taken back to Doing stays there.
  applied boolean NOT NULL DEFAULT false,
  read_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, ref)
);

-- Links made because a pull request names the task, so one that was removed
-- isn't made again.
CREATE TABLE github_links (
  workspace_id uuid NOT NULL DEFAULT app_ws(),
  issue_id uuid NOT NULL,
  ref text NOT NULL,
  PRIMARY KEY (workspace_id, issue_id, ref),
  FOREIGN KEY (workspace_id, issue_id) REFERENCES issues (workspace_id, id) ON DELETE CASCADE
);

GRANT SELECT, INSERT, UPDATE, DELETE ON github_connections, github_prs, github_links TO pivot_app;

ALTER TABLE github_connections ENABLE ROW LEVEL SECURITY;
CREATE POLICY ws ON github_connections USING (workspace_id = app_ws()) WITH CHECK (workspace_id = app_ws());
ALTER TABLE github_prs ENABLE ROW LEVEL SECURITY;
CREATE POLICY ws ON github_prs USING (workspace_id = app_ws()) WITH CHECK (workspace_id = app_ws());
ALTER TABLE github_links ENABLE ROW LEVEL SECURITY;
CREATE POLICY ws ON github_links USING (workspace_id = app_ws()) WITH CHECK (workspace_id = app_ws());

-- A pull request's address as github_prs keeps it; NULL for any other address.
CREATE FUNCTION pr_ref(url text) RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT lower(substring(url FROM '^https?://github\.com/([A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+/pull/[0-9]{1,9})([/?#]|$)'))
$$;

-- How a linked pull request stands, or NULL if that isn't known. No title:
-- people outside the project can write those, and agents read this. (address,
-- not url: a column's name would win over the argument's.)
CREATE FUNCTION pr_json(ws uuid, address text) RETURNS jsonb LANGUAGE sql STABLE AS $$
  SELECT jsonb_build_object('state', g.state, 'checks', g.checks)
  FROM github_prs g WHERE g.workspace_id = ws AND g.ref = pr_ref(address) AND g.state <> 'unseen'
$$;

CREATE OR REPLACE FUNCTION ref_json(r issue_refs) RETURNS jsonb LANGUAGE sql STABLE AS $$
  SELECT jsonb_build_object('id', r.id, 'issueId', r.issue_id, 'kind', r.kind, 'url', r.url,
    'title', r.title, 'sessionId', r.session_id, 'createdAt', iso(r.created_at))
    || COALESCE((SELECT jsonb_build_object('pr', x) FROM pr_json(r.workspace_id, r.url) x WHERE x IS NOT NULL), '{}')
$$;

-- prs keeps its shape, addresses alone; prStatus says how the known ones stand.
CREATE OR REPLACE FUNCTION doing_json(i issues) RETURNS jsonb LANGUAGE sql STABLE AS $$
  SELECT jsonb_build_object('key', i.key, 'summary', i.summary, 'lastActivity', iso(i.updated_at),
    'quietDays', CAST(floor(extract(epoch FROM now() - i.updated_at) / 86400) AS integer),
    'next', (SELECT left(split_part(c.body, '**Next** ', 2), 500) FROM comments c
      WHERE c.issue_id = i.id AND c.kind = 'log' AND c.body LIKE '%**Next** %'
      ORDER BY c.created_at DESC LIMIT 1),
    'prs', (SELECT COALESCE(jsonb_agg(r.url ORDER BY r.created_at), '[]') FROM issue_refs r
      WHERE r.issue_id = i.id AND r.kind = 'pr'))
    || COALESCE((SELECT jsonb_build_object('prStatus', jsonb_agg(jsonb_build_object('url', r.url)
        || pr_json(r.workspace_id, r.url) ORDER BY r.created_at))
      FROM issue_refs r WHERE r.issue_id = i.id AND pr_json(r.workspace_id, r.url) IS NOT NULL
      HAVING count(*) > 0), '{}')
$$;

-- A pull request that waits for the human, with the tasks it is on. project:
-- the first live one that has the repository, or a task it is on.
CREATE FUNCTION review_json(g github_prs) RETURNS jsonb LANGUAGE sql STABLE AS $$
  SELECT jsonb_build_object('url', g.url, 'title', g.title, 'checks', g.checks,
    'projectId', COALESCE(
      (SELECT i.project_id FROM issue_refs r JOIN issues i ON i.id = r.issue_id
        WHERE r.workspace_id = g.workspace_id AND pr_ref(r.url) = g.ref ORDER BY r.created_at LIMIT 1),
      (SELECT x.project_id FROM places x JOIN projects p ON p.id = x.project_id
        WHERE x.workspace_id = g.workspace_id AND x.kind = 'git'
          AND lower(x.location) = 'github.com/' || split_part(g.ref, '/pull/', 1)
        ORDER BY p.active_at DESC LIMIT 1)),
    'tasks', (SELECT COALESCE(jsonb_agg(DISTINCT i.key), '[]') FROM issue_refs r JOIN issues i ON i.id = r.issue_id
      WHERE r.workspace_id = g.workspace_id AND pr_ref(r.url) = g.ref))
$$;

-- History can say GitHub did it.
ALTER TABLE changes DROP CONSTRAINT changes_via_check;
ALTER TABLE changes ADD CONSTRAINT changes_via_check CHECK (via IN ('app', 'agent', 'import', 'system', 'github'));
