-- Handing work between sessions, and between agents and the human.
--
-- Same Data API rules as 0001: CAST(x AS t), no colon before a word.

-- An MCP client keeps one Mcp-Session-Id for as long as it is connected, but
-- may check in again after wrapping up. Each later session on the connection
-- names the id the client sends, and the newest one is the live one.
ALTER TABLE sessions ADD COLUMN connection uuid;
CREATE INDEX sessions_connection ON sessions (workspace_id, connection) WHERE connection IS NOT NULL;

ALTER TABLE issues
  -- needs_you: what the human must do, and for a decision, the choices offered.
  ADD COLUMN needs_step text NOT NULL DEFAULT '' CHECK (length(needs_step) <= 2000),
  ADD COLUMN needs_choices jsonb NOT NULL DEFAULT '[]'
    CHECK (jsonb_typeof(needs_choices) = 'array' AND jsonb_array_length(needs_choices) <= 4),
  -- {"step", "answer", "at"}: the human's reply, until an agent picks the task up again.
  ADD COLUMN answered jsonb CHECK (jsonb_typeof(answered) = 'object' AND length(CAST(answered AS text)) <= 10000);

CREATE OR REPLACE FUNCTION normalize_issue() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.status := CASE NEW.status
    WHEN 'todo' THEN 'ready'
    WHEN 'in_progress' THEN 'doing'
    WHEN 'in_review' THEN 'verify'
    ELSE NEW.status END;
  IF NEW.status <> 'needs_you' THEN
    NEW.needs_where := NULL;
    NEW.needs_step := '';
    NEW.needs_choices := '[]';
  END IF;
  IF NEW.status <> 'ready' THEN
    NEW.answered := NULL;
  END IF;
  IF NEW.status = 'dropped' AND (TG_OP = 'INSERT' OR OLD.status <> 'dropped')
     AND NEW.resolution = '' AND NEW.superseded_by IS NULL AND NEW.external IS NULL THEN
    RAISE EXCEPTION 'Say why % is dropped, or name the task that supersedes it', NEW.key
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;

CREATE OR REPLACE FUNCTION issue_json(i issues) RETURNS jsonb LANGUAGE sql STABLE AS $$
  SELECT jsonb_build_object(
    'id', i.id, 'projectId', i.project_id, 'key', i.key, 'type', i.type,
    'summary', i.summary, 'description', i.description, 'status', i.status,
    'priority', i.priority, 'assigneeId', i.assignee_id, 'reporterId', i.reporter_id,
    'trackId', i.track_id, 'milestoneId', i.milestone_id, 'needsWhere', i.needs_where,
    'needsStep', i.needs_step, 'needsChoices', i.needs_choices, 'answered', i.answered,
    'doneWhen', i.done_when, 'resolution', i.resolution, 'supersededBy', i.superseded_by,
    'labels', to_jsonb(i.labels), 'rank', i.rank, 'aliases', to_jsonb(i.aliases),
    'createdAt', iso(i.created_at), 'updatedAt', iso(i.updated_at))
    || CASE WHEN i.external IS NULL THEN '{}' ELSE jsonb_build_object('external', jsonb_build_object(
      'source', i.external->'source', 'key', i.external->'key', 'url', i.external->'url',
      'attachments', COALESCE(i.external->'attachments', '0'))) END
$$;

-- Steps already waiting were kept only in the work log.
ALTER TABLE issues DISABLE TRIGGER USER;
UPDATE issues i SET needs_step = left(l.step, 2000)
  FROM (SELECT DISTINCT ON (issue_id) issue_id, substr(body, length('**Needs you** ') + 1) AS step
    FROM comments WHERE kind = 'log' AND body LIKE '**Needs you** %' ORDER BY issue_id, created_at DESC) l
  WHERE l.issue_id = i.id AND i.status = 'needs_you';
ALTER TABLE issues ENABLE TRIGGER USER;

-- History records the step too. The answer is a note, which it already records.
DROP TRIGGER record_change ON issues;
CREATE TRIGGER record_change AFTER INSERT OR UPDATE OR DELETE ON issues FOR EACH ROW EXECUTE FUNCTION record_change(
  'task', 'project_id=project', 'key=key', 'type=type', 'summary=title', 'description=description',
  'status=status', 'needs_where=needsWhere', 'needs_step=needsStep', 'priority=priority', 'assignee_id=assignee',
  'track_id=track', 'milestone_id=milestone', 'done_when=doneWhen', 'resolution=resolution',
  'superseded_by=supersededBy', 'labels=labels');

-- A task in Doing, as a session about to pick up work needs it: how long it
-- has been quiet, the last "next" in its log, and its pull requests.
CREATE FUNCTION doing_json(i issues) RETURNS jsonb LANGUAGE sql STABLE AS $$
  SELECT jsonb_build_object('key', i.key, 'summary', i.summary, 'lastActivity', iso(i.updated_at),
    'quietDays', CAST(floor(extract(epoch FROM now() - i.updated_at) / 86400) AS integer),
    'next', (SELECT left(split_part(c.body, '**Next** ', 2), 500) FROM comments c
      WHERE c.issue_id = i.id AND c.kind = 'log' AND c.body LIKE '%**Next** %'
      ORDER BY c.created_at DESC LIMIT 1),
    'prs', (SELECT COALESCE(jsonb_agg(r.url ORDER BY r.created_at), '[]') FROM issue_refs r
      WHERE r.issue_id = i.id AND r.kind = 'pr'))
$$;
