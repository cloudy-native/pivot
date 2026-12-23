-- The history told by session: which tasks each one touched, how long
-- something has waited for the person, and when they last looked.
--
-- Same Data API rules as 0001: CAST(x AS t), no colon before a word.

CREATE INDEX changes_session ON changes (workspace_id, session_id, at);

-- When the person had History open: the last time, and the time before this
-- visit. Two, so that opening it twice in a row still tells the same story.
ALTER TABLE members
  ADD COLUMN history_open_at timestamptz,
  ADD COLUMN history_seen_at timestamptz;

-- Leaving and coming back within half an hour is one visit.
CREATE FUNCTION last_looked(m members) RETURNS timestamptz LANGUAGE sql STABLE AS $$
  SELECT CASE WHEN m.history_open_at < now() - interval '30 minutes' THEN m.history_open_at ELSE m.history_seen_at END
$$;

-- A moment as history_time reads it, or "last looked": when this person last
-- had History open, or a week ago if they never did.
CREATE FUNCTION said_time(said text, m members, upto boolean) RETURNS timestamptz LANGUAGE sql STABLE AS $$
  SELECT CASE WHEN lower(trim(said)) ~ '^(since\s+)?((i|you|they|the human)\s+)?last\s+looked$'
    THEN COALESCE(last_looked(m), now() - interval '7 days') ELSE history_time(said, m.time_zone, upto) END
$$;

-- An agent's name without its version: clients send "claude-code 2.1.357-ccs.sha…".
CREATE FUNCTION agent_name(said text) RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE lower(n)
    WHEN 'claude-code' THEN 'Claude Code'
    WHEN 'claude-ai' THEN 'Claude'
    WHEN 'claude-desktop' THEN 'Claude Desktop'
    WHEN 'codex' THEN 'Codex'
    WHEN 'codex-mcp-client' THEN 'Codex'
    WHEN 'cursor' THEN 'Cursor'
    WHEN 'cursor-vscode' THEN 'Cursor'
    WHEN 'gemini-cli-mcp-client' THEN 'Gemini CLI'
    ELSE n END
  FROM (SELECT regexp_replace(trim(said), '\s+v?[0-9]+\.[0-9]\S*$', '') AS n) x
$$;

-- Whether a change, or a session, was made by whom they said: "human", "agents", or an agent's name.
CREATE FUNCTION made_by(via text, agent text, said text) RETURNS boolean LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE
    WHEN said IS NULL THEN true
    WHEN lower(said) IN ('human', 'the human', 'you', 'me') THEN via = 'app'
    WHEN lower(said) IN ('agent', 'agents', 'an agent') THEN via = 'agent'
    ELSE via = 'agent' AND (strpos(lower(agent_name(agent)), lower(said)) > 0 OR strpos(lower(agent), lower(said)) > 0) END
$$;

-- wrapped: it left a summary. running: heard from in the last hour. stopped:
-- it went quiet, or was closed, without wrapping up.
CREATE FUNCTION session_state(s sessions) RETURNS text LANGUAGE sql STABLE AS $$
  SELECT CASE
    WHEN s.summary <> '' THEN 'wrapped'
    WHEN s.ended_at IS NULL AND GREATEST(s.started_at, (SELECT max(c.at) FROM changes c
      WHERE c.workspace_id = s.workspace_id AND c.session_id = s.id)) > now() - interval '1 hour' THEN 'running'
    ELSE 'stopped' END
$$;

-- In Needs you, in a project that isn't shelved: what Home shows.
CREATE FUNCTION is_waiting(i issues) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT i.status = 'needs_you' AND NOT EXISTS (SELECT 1 FROM projects p
    WHERE p.id = i.project_id AND p.stage IN ('paused', 'abandoned', 'retired'))
$$;

-- Since when a task has been in Needs you. One put there before history was
-- kept, or by an import, has waited since its last update at least.
CREATE FUNCTION waiting_since(i issues) RETURNS timestamptz LANGUAGE sql STABLE AS $$
  SELECT CASE WHEN i.status = 'needs_you' THEN COALESCE(
    (SELECT max(c.at) FROM changes c WHERE c.workspace_id = i.workspace_id AND c.issue_id = i.id AND c.kind = 'task'
       AND c.fields @> '[{"field": "status", "to": "needs_you"}]'),
    i.updated_at) END
$$;

-- The kinds of change people ask for. The names are in KINDS (changes.rs).
CREATE FUNCTION change_is(c changes, what text) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT CASE what
    WHEN 'finished' THEN c.kind = 'task' AND c.fields @> '[{"field": "status", "to": "done"}]'
    WHEN 'needs_you' THEN c.kind = 'task' AND c.fields @> '[{"field": "status", "to": "needs_you"}]'
    WHEN 'waiting' THEN c.kind = 'task' AND c.fields @> '[{"field": "status", "to": "needs_you"}]'
      AND EXISTS (SELECT 1 FROM issues i WHERE i.id = c.issue_id AND is_waiting(i) AND waiting_since(i) = c.at)
    WHEN 'deletes' THEN c.action IN ('deleted', 'merged', 'revoked')
      OR (c.kind = 'task' AND c.fields @> '[{"field": "status", "to": "dropped"}]')
    WHEN 'builds' THEN c.kind = 'artifact' AND c.action = 'created'
      AND EXISTS (SELECT 1 FROM artifacts a WHERE a.id = c.item_id AND a.kind IN ('build', 'release'))
    WHEN 'rules' THEN c.kind = 'project' AND c.action = 'changed' AND (c.fields @> '[{"field": "rules"}]' OR c.fields @> '[{"field": "brief"}]'
      OR c.fields @> '[{"field": "stage"}]')
    WHEN 'log' THEN c.kind IN ('log', 'note')
    WHEN 'links' THEN c.kind = 'link'
    WHEN 'stopped' THEN EXISTS (SELECT 1 FROM sessions s WHERE s.id = c.session_id AND session_state(s) = 'stopped')
    ELSE what IS NULL END
$$;

-- As before, with the agent's clean name.
CREATE OR REPLACE FUNCTION change_json(c changes, clip integer) RETURNS jsonb LANGUAGE sql STABLE AS $$
  SELECT jsonb_build_object('id', c.id, 'at', iso(c.at), 'memberId', c.member_id, 'via', c.via, 'agent', agent_name(c.agent),
    'sessionId', c.session_id, 'kind', c.kind, 'action', c.action, 'projectId', c.project_id,
    'fromProjectId', c.from_project_id, 'issueId', c.issue_id, 'itemId', c.item_id, 'key', c.label, 'title', c.title,
    'fields', COALESCE((SELECT jsonb_agg(jsonb_build_object('field', f->'field',
        'from', change_clip(f->'from', clip), 'to', change_clip(f->'to', clip)) ORDER BY k)
      FROM jsonb_array_elements(c.fields) WITH ORDINALITY AS x(f, k)), '[]'))
$$;

CREATE OR REPLACE FUNCTION session_json(s sessions) RETURNS jsonb LANGUAGE sql STABLE AS $$
  SELECT jsonb_build_object('id', s.id, 'projectId', s.project_id, 'memberId', s.member_id,
    'agent', agent_name(s.agent), 'model', s.model, 'repo', s.repo, 'branch', s.branch, 'device', s.device,
    'summary', s.summary, 'costUsd', s.cost_usd, 'startedAt', iso(s.started_at), 'endedAt', iso(s.ended_at))
$$;
