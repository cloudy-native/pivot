-- Re-keying imported tasks. Imported tasks keep their Jira keys (DIN-12)
-- even after their epic becomes its own project; an import can now give them
-- their project's key (PAY-3) instead. A task's earlier keys are kept as
-- aliases, so old references (commits, PRs, notes) still find it.
--
-- Same Data API rules as 0001: CAST(x AS t), no colon before a word.

-- Earlier keys, upper case, oldest first.
ALTER TABLE issues ADD COLUMN aliases text[] NOT NULL DEFAULT '{}';
CREATE INDEX issues_aliases ON issues USING gin (aliases);

-- Imported tasks whose key already differs from Jira's (a clash suffix).
UPDATE issues SET aliases = ARRAY[upper(external->>'key')]
  WHERE external IS NOT NULL AND external->>'key' IS NOT NULL AND upper(external->>'key') <> upper(key);

-- Import options: {"rekey": true, "keys": {"<project id>": "PAY"}}.
ALTER TABLE import_jobs ADD COLUMN options jsonb NOT NULL DEFAULT '{}'
  CHECK (jsonb_typeof(options) = 'object');

CREATE OR REPLACE FUNCTION issue_json(i issues) RETURNS jsonb LANGUAGE sql STABLE AS $$
  SELECT jsonb_build_object(
    'id', i.id, 'projectId', i.project_id, 'key', i.key, 'type', i.type,
    'summary', i.summary, 'description', i.description, 'status', i.status,
    'priority', i.priority, 'assigneeId', i.assignee_id, 'reporterId', i.reporter_id,
    'trackId', i.track_id, 'milestoneId', i.milestone_id, 'needsWhere', i.needs_where,
    'doneWhen', i.done_when, 'resolution', i.resolution, 'supersededBy', i.superseded_by,
    'labels', to_jsonb(i.labels), 'rank', i.rank, 'aliases', to_jsonb(i.aliases),
    'createdAt', iso(i.created_at), 'updatedAt', iso(i.updated_at))
    || CASE WHEN i.external IS NULL THEN '{}' ELSE jsonb_build_object('external', jsonb_build_object(
      'source', i.external->'source', 'key', i.external->'key', 'url', i.external->'url',
      'attachments', COALESCE(i.external->'attachments', '0'))) END
$$;
