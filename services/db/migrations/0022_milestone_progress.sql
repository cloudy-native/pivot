-- How far a milestone's tasks are, counted as the app does (progress() in web/src/data/rules.ts). Dropped tasks
-- don't count; Doing and Verify are both under way.
--
-- Same Data API rules as 0001: CAST(x AS t), no colon before a word.

CREATE INDEX issues_milestone ON issues (workspace_id, milestone_id) WHERE milestone_id IS NOT NULL;

CREATE FUNCTION milestone_progress(milestone uuid) RETURNS jsonb LANGUAGE sql STABLE AS $$
  SELECT jsonb_build_object(
    'total', count(*),
    'done', count(*) FILTER (WHERE i.status = 'done'),
    'active', count(*) FILTER (WHERE i.status IN ('doing', 'verify')),
    'waiting', count(*) FILTER (WHERE i.status = 'needs_you'),
    'rest', count(*) FILTER (WHERE i.status IN ('later', 'ready')))
  FROM issues i WHERE i.milestone_id = milestone AND i.status <> 'dropped'
$$;
