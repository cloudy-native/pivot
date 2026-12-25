-- How many review threads on a pull request nobody has resolved yet.
--
-- Same Data API rules as 0001: CAST(x AS t), no colon before a word.

ALTER TABLE github_prs ADD COLUMN threads integer NOT NULL DEFAULT 0 CHECK (threads >= 0);

-- A number only: agents read this, and the comments are other people's words.
CREATE OR REPLACE FUNCTION pr_json(ws uuid, address text) RETURNS jsonb LANGUAGE sql STABLE AS $$
  SELECT jsonb_build_object('state', g.state, 'checks', g.checks)
    || CASE WHEN g.threads > 0 THEN jsonb_build_object('threads', g.threads) ELSE '{}' END
  FROM github_prs g WHERE g.workspace_id = ws AND g.ref = pr_ref(address) AND g.state <> 'unseen'
$$;

CREATE OR REPLACE FUNCTION review_json(g github_prs) RETURNS jsonb LANGUAGE sql STABLE AS $$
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
    || CASE WHEN g.threads > 0 THEN jsonb_build_object('threads', g.threads) ELSE '{}' END
$$;
