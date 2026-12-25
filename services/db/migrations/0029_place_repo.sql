-- Which GitHub repository a place is, by the name it has now. A project often
-- keeps a repository's old name as a second place (docs/design/github.md), and
-- the two are one.
--
-- Same Data API rules as 0001: CAST(x AS t), no colon before a word.

-- Old name -> name now, both "owner/repo" in lower case, as the last read found them.
ALTER TABLE github_connections ADD COLUMN renamed jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(renamed) = 'object');

-- "owner/repo", or NULL for any other place.
CREATE FUNCTION place_repo(p places) RETURNS text LANGUAGE sql STABLE AS $$
  SELECT COALESCE((SELECT c.renamed->>r.name FROM github_connections c WHERE c.workspace_id = p.workspace_id), r.name)
  FROM (SELECT lower(substring(regexp_replace(p.location, '(\.git)?/?$', '')
    FROM '(?i)(?:^|[/@])github\.com[:/]([A-Z0-9_.-]+/[A-Z0-9_.-]+)$')) AS name) r
  WHERE p.kind = 'git'
$$;

CREATE OR REPLACE FUNCTION place_json(p places) RETURNS jsonb LANGUAGE sql STABLE AS $$
  SELECT jsonb_build_object('id', p.id, 'projectId', p.project_id, 'kind', p.kind,
    'location', p.location, 'description', p.description, 'paths', p.paths)
    || COALESCE((SELECT jsonb_build_object('repo', r) FROM place_repo(p) r WHERE r IS NOT NULL), '{}')
$$;
