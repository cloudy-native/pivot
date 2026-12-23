-- The history of a workspace: one row in changes for each thing that was
-- created, changed or deleted, with who did it and the values before and
-- after. Triggers write it in the same transaction as the change, so no write
-- path can forget to, and a change that is rolled back leaves no trace.
--
-- Who is acting comes from transaction-local settings (begin_as in db):
-- app.me, app.via, app.session and app.token.
--
-- Same Data API rules as 0001: CAST(x AS t), no colon before a word.

CREATE TABLE changes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL DEFAULT app_ws() REFERENCES workspaces ON DELETE CASCADE,
  -- When the row was written, not when its transaction began.
  at timestamptz NOT NULL DEFAULT clock_timestamp(),
  -- Ids below have no foreign keys on purpose: history outlives what it describes.
  member_id uuid,
  via text NOT NULL CHECK (via IN ('app', 'agent', 'import', 'system')),
  session_id uuid,
  -- The agent's name at the time (its client, else its token's name).
  agent text NOT NULL DEFAULT '',
  kind text NOT NULL,
  action text NOT NULL,
  -- NULL for what belongs to no project (tokens, imports).
  project_id uuid,
  -- The project it left, when a task moved or a project was merged.
  from_project_id uuid,
  -- The task it is about, or belongs to.
  issue_id uuid,
  item_id uuid,
  -- The key of the task or project, and the title or first words at the time.
  label text NOT NULL DEFAULT '',
  title text NOT NULL DEFAULT '',
  -- [{"field", "from", "to"}]; names, not ids, so it still reads once they are gone.
  fields jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(fields) = 'array')
);
CREATE INDEX changes_at ON changes (workspace_id, at DESC);
CREATE INDEX changes_project ON changes (workspace_id, project_id, at DESC);
CREATE INDEX changes_issue ON changes (workspace_id, issue_id, at DESC);

-- Append only: requests can add and read, never edit or remove.
GRANT SELECT, INSERT ON changes TO pivot_app;
ALTER TABLE changes ENABLE ROW LEVEL SECURITY;
CREATE POLICY ws ON changes USING (workspace_id = app_ws()) WITH CHECK (workspace_id = app_ws());

-- A transaction-local setting, or NULL.
CREATE FUNCTION app_setting(name text) RETURNS text LANGUAGE sql STABLE AS $$
  SELECT NULLIF(current_setting('app.' || name, true), '')
$$;

-- A column's value as history shows it: the name behind an id, else the value.
CREATE FUNCTION change_value(tbl text, col text, r jsonb) RETURNS jsonb LANGUAGE sql STABLE AS $$
  SELECT CASE
    WHEN r->>col IS NULL THEN NULL
    WHEN col = 'project_id' THEN (SELECT to_jsonb(name) FROM projects WHERE id = CAST(r->>col AS uuid))
    WHEN col = 'track_id' THEN (SELECT to_jsonb(name) FROM tracks WHERE id = CAST(r->>col AS uuid))
    WHEN col = 'milestone_id' THEN (SELECT to_jsonb(name) FROM milestones WHERE id = CAST(r->>col AS uuid))
    WHEN col = 'issue_id' THEN (SELECT to_jsonb(key) FROM issues WHERE id = CAST(r->>col AS uuid))
    WHEN col = 'assignee_id' THEN (SELECT to_jsonb(name) FROM members WHERE id = CAST(r->>col AS uuid))
    WHEN col = 'superseded_by' AND tbl = 'issues' THEN (SELECT to_jsonb(key) FROM issues WHERE id = CAST(r->>col AS uuid))
    WHEN col = 'superseded_by' THEN (SELECT to_jsonb(name) FROM tracks WHERE id = CAST(r->>col AS uuid))
    ELSE r->col END
$$;

-- Arguments: the kind, then "column=field" for each column worth recording.
-- Left out on purpose: ranks, timestamps, counters and import bookkeeping.
CREATE FUNCTION record_change() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  o jsonb;
  n jsonb;
  r jsonb;
  ws uuid;
  c changes;
  parent issues;
  col text;
  fld text;
  i integer;
BEGIN
  -- Imports and demo data are recorded as one entry, not row by row.
  IF app_setting('history') = 'off' THEN
    RETURN NULL;
  END IF;
  IF TG_OP <> 'INSERT' THEN
    o := to_jsonb(OLD);
  END IF;
  IF TG_OP <> 'DELETE' THEN
    n := to_jsonb(NEW);
  END IF;
  r := COALESCE(n, o);
  ws := CAST(r->>'workspace_id' AS uuid);
  c.kind := TG_ARGV[0];
  c.action := CASE TG_OP WHEN 'INSERT' THEN 'created' WHEN 'UPDATE' THEN 'changed' ELSE 'deleted' END;
  c.item_id := CAST(r->>'id' AS uuid);
  c.fields := '[]';

  IF TG_OP = 'UPDATE' THEN
    FOR i IN 1 .. TG_NARGS - 1 LOOP
      col := split_part(TG_ARGV[i], '=', 1);
      fld := split_part(TG_ARGV[i], '=', 2);
      IF o->col IS DISTINCT FROM n->col THEN
        c.fields := c.fields || jsonb_build_array(jsonb_build_object('field', fld,
          'from', change_value(TG_TABLE_NAME, col, o), 'to', change_value(TG_TABLE_NAME, col, n)));
      END IF;
    END LOOP;
    IF c.fields = '[]' THEN
      RETURN NULL;
    END IF;
  END IF;

  IF TG_TABLE_NAME = 'projects' THEN
    c.project_id := c.item_id;
    c.label := r->>'key';
    c.title := r->>'name';
    IF TG_OP = 'INSERT' THEN
      c.fields := jsonb_build_array(jsonb_build_object('field', 'stage', 'from', NULL, 'to', r->'stage'));
    ELSIF TG_OP = 'DELETE' AND app_setting('merge_into') IS NOT NULL THEN
      c.action := 'merged';
      c.from_project_id := c.item_id;
      c.project_id := CAST(app_setting('merge_into') AS uuid);
      c.fields := jsonb_build_array(jsonb_build_object('field', 'project', 'from', r->'name',
        'to', (SELECT name FROM projects WHERE id = c.project_id)));
    END IF;
  ELSIF TG_TABLE_NAME = 'issues' THEN
    c.project_id := CAST(r->>'project_id' AS uuid);
    c.issue_id := c.item_id;
    c.label := r->>'key';
    c.title := r->>'summary';
    IF TG_OP = 'INSERT' THEN
      IF app_setting('restoring') = 'on' THEN
        c.action := 'restored';
      END IF;
      c.fields := jsonb_build_array(jsonb_build_object('field', 'status', 'from', NULL, 'to', r->'status'));
    ELSIF TG_OP = 'UPDATE' AND o->'project_id' <> n->'project_id' THEN
      c.from_project_id := CAST(o->>'project_id' AS uuid);
    ELSIF TG_OP = 'DELETE' AND NOT EXISTS (SELECT 1 FROM projects WHERE id = c.project_id) THEN
      -- Gone with its project, which has its own entry.
      RETURN NULL;
    END IF;
  ELSIF TG_TABLE_NAME IN ('comments', 'issue_refs', 'issue_links') THEN
    SELECT * INTO parent FROM issues
      WHERE id = CAST(COALESCE(r->>'issue_id', r->>'from_id') AS uuid) AND workspace_id = ws;
    -- Gone with its task, or back with it.
    IF parent.id IS NULL OR app_setting('restoring') = 'on' THEN
      RETURN NULL;
    END IF;
    c.project_id := parent.project_id;
    c.issue_id := parent.id;
    c.label := parent.key;
    IF TG_TABLE_NAME = 'comments' THEN
      c.kind := r->>'kind';
      c.title := left(r->>'body', 500);
    ELSIF TG_TABLE_NAME = 'issue_refs' THEN
      c.title := COALESCE(NULLIF(r->>'title', ''), r->>'url');
      IF TG_OP <> 'UPDATE' THEN
        c.fields := jsonb_build_array(jsonb_build_object('field', 'url',
          'from', CASE WHEN TG_OP = 'DELETE' THEN r->'url' END, 'to', CASE WHEN TG_OP = 'INSERT' THEN r->'url' END));
      END IF;
    ELSE
      c.item_id := CAST(r->>'to_id' AS uuid);
      SELECT key || ' ' || summary INTO c.title FROM issues WHERE id = c.item_id AND workspace_id = ws;
      IF r->>'kind' <> 'blocks' OR c.title IS NULL THEN
        RETURN NULL;
      END IF;
    END IF;
  ELSIF TG_TABLE_NAME = 'api_tokens' THEN
    c.title := r->>'name';
    IF TG_OP = 'INSERT' THEN
      c.fields := jsonb_build_array(jsonb_build_object('field', 'scope', 'from', NULL, 'to', r->'scope'));
    ELSE
      c.action := 'revoked';
      c.fields := '[]';
    END IF;
  ELSE
    -- Tracks, milestones, places, artifacts.
    c.project_id := CAST(r->>'project_id' AS uuid);
    c.title := COALESCE(r->>'name', r->>'location');
    c.issue_id := CAST(r->>'issue_id' AS uuid);
    c.label := COALESCE((SELECT key FROM issues WHERE id = c.issue_id AND workspace_id = ws), '');
    IF TG_OP = 'DELETE' AND NOT EXISTS (SELECT 1 FROM projects WHERE id = c.project_id) THEN
      RETURN NULL;
    END IF;
    IF TG_TABLE_NAME = 'artifacts' AND TG_OP = 'INSERT' THEN
      c.fields := jsonb_build_array(jsonb_build_object('field', 'location', 'from', NULL, 'to', r->'location'));
    END IF;
  END IF;

  c.session_id := (SELECT id FROM sessions WHERE id = CAST(app_setting('session') AS uuid) AND workspace_id = ws);
  INSERT INTO changes (workspace_id, member_id, via, session_id, agent, kind, action, project_id, from_project_id,
      issue_id, item_id, label, title, fields)
    VALUES (ws, CAST(app_setting('me') AS uuid), COALESCE(app_setting('via'), 'system'), c.session_id,
      COALESCE(
        (SELECT NULLIF(agent, '') FROM sessions WHERE id = c.session_id),
        (SELECT name FROM api_tokens WHERE id = CAST(app_setting('token') AS uuid) AND workspace_id = ws), ''),
      c.kind, c.action, c.project_id, c.from_project_id, c.issue_id, c.item_id,
      COALESCE(c.label, ''), COALESCE(c.title, ''), c.fields);
  RETURN NULL;
END
$$;

CREATE TRIGGER record_change AFTER INSERT OR UPDATE OR DELETE ON projects FOR EACH ROW EXECUTE FUNCTION record_change(
  'project', 'name=name', 'key=key', 'short=badge', 'color=color', 'stage=stage', 'stage_note=stageNote',
  'wake_on=wakeOn', 'idle_days=idleDays', 'brief=brief', 'rules=rules', 'check_warnings=checkWarnings');
CREATE TRIGGER record_change AFTER INSERT OR UPDATE OR DELETE ON issues FOR EACH ROW EXECUTE FUNCTION record_change(
  'task', 'project_id=project', 'key=key', 'type=type', 'summary=title', 'description=description',
  'status=status', 'needs_where=needsWhere', 'priority=priority', 'assignee_id=assignee', 'track_id=track',
  'milestone_id=milestone', 'done_when=doneWhen', 'resolution=resolution', 'superseded_by=supersededBy', 'labels=labels');
CREATE TRIGGER record_change AFTER INSERT OR UPDATE OR DELETE ON tracks FOR EACH ROW EXECUTE FUNCTION record_change(
  'track', 'project_id=project', 'name=name', 'description=description', 'state=state', 'superseded_by=supersededBy');
CREATE TRIGGER record_change AFTER INSERT OR UPDATE OR DELETE ON milestones FOR EACH ROW EXECUTE FUNCTION record_change(
  'milestone', 'project_id=project', 'name=name', 'due=due', 'state=state');
CREATE TRIGGER record_change AFTER INSERT OR UPDATE OR DELETE ON places FOR EACH ROW EXECUTE FUNCTION record_change(
  'place', 'project_id=project', 'kind=kind', 'location=location', 'description=description', 'paths=paths');
CREATE TRIGGER record_change AFTER INSERT OR UPDATE OR DELETE ON artifacts FOR EACH ROW EXECUTE FUNCTION record_change(
  'artifact', 'project_id=project', 'issue_id=task', 'name=name', 'kind=kind', 'location=location',
  'description=description', 'status=status', 'milestone_id=milestone', 'expires_at=expiresAt');
CREATE TRIGGER record_change AFTER INSERT OR UPDATE OR DELETE ON comments FOR EACH ROW EXECUTE FUNCTION record_change(
  'note', 'body=body');
CREATE TRIGGER record_change AFTER INSERT OR UPDATE OR DELETE ON issue_refs FOR EACH ROW EXECUTE FUNCTION record_change(
  'link', 'title=title');
CREATE TRIGGER record_change AFTER INSERT OR DELETE ON issue_links FOR EACH ROW EXECUTE FUNCTION record_change('block');
-- Not on every use of a token, only when it is made and when it is revoked.
CREATE TRIGGER record_change AFTER INSERT OR UPDATE OF revoked_at ON api_tokens FOR EACH ROW EXECUTE FUNCTION record_change(
  'token', 'revoked_at=revoked');

-- Long text cut to n characters; the ellipsis says so.
CREATE FUNCTION change_clip(v jsonb, n integer) RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE WHEN jsonb_typeof(v) = 'string' AND length(v #>> '{}') > n THEN to_jsonb(left(v #>> '{}', n) || '…') ELSE v END
$$;

CREATE FUNCTION change_json(c changes, clip integer) RETURNS jsonb LANGUAGE sql STABLE AS $$
  SELECT jsonb_build_object('id', c.id, 'at', iso(c.at), 'memberId', c.member_id, 'via', c.via, 'agent', c.agent,
    'sessionId', c.session_id, 'kind', c.kind, 'action', c.action, 'projectId', c.project_id,
    'fromProjectId', c.from_project_id, 'issueId', c.issue_id, 'itemId', c.item_id, 'key', c.label, 'title', c.title,
    'fields', COALESCE((SELECT jsonb_agg(jsonb_build_object('field', f->'field',
        'from', change_clip(f->'from', clip), 'to', change_clip(f->'to', clip)) ORDER BY k)
      FROM jsonb_array_elements(c.fields) WITH ORDINALITY AS x(f, k)), '[]'))
$$;

-- A moment as people say it, in their time zone: "monday" (the last one
-- before today), "yesterday", "3d", a date, or an ISO time. As the end of a
-- range (upto), a day means all of it.
CREATE FUNCTION history_time(said text, tz text, upto boolean) RETURNS timestamptz LANGUAGE plpgsql STABLE AS $$
DECLARE
  t text := regexp_replace(lower(trim(said)), '^(since\s+)?(last\s+)?', '');
  today date := CAST(now() AT TIME ZONE tz AS date);
  d date;
  m text[];
  dow integer;
BEGIN
  IF t = 'now' THEN
    RETURN now();
  END IF;
  m := regexp_match(t, '^([0-9]{1,4})\s*(h|d|w|hours?|days?|weeks?)(\s+ago)?$');
  IF m IS NOT NULL THEN
    RETURN now() - CAST(m[1] AS integer) *
      CASE left(m[2], 1) WHEN 'h' THEN interval '1 hour' WHEN 'd' THEN interval '1 day' ELSE interval '7 days' END;
  END IF;
  dow := array_position(ARRAY['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'], left(t, 3));
  IF t = 'today' THEN
    d := today;
  ELSIF t = 'yesterday' THEN
    d := today - 1;
  ELSIF dow IS NOT NULL AND t ~ '^(mon|tues?|wed(nes)?|thu(rs?)?|fri|sat(ur)?|sun)(day)?$' THEN
    d := today - 1 - (CAST(extract(isodow FROM today) AS integer) - 1 - dow + 7) % 7;
  ELSIF t ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' THEN
    d := CAST(t AS date);
  ELSIF t ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}[t ].*(z|[+-][0-9]{2}(.?[0-9]{2})?)$' THEN
    RETURN CAST(t AS timestamptz);
  ELSIF t ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}[t ]' THEN
    RETURN CAST(t AS timestamp) AT TIME ZONE tz;
  ELSE
    RAISE EXCEPTION 'invalid' USING ERRCODE = 'invalid_datetime_format';
  END IF;
  RETURN CAST(d + CASE WHEN upto THEN 1 ELSE 0 END AS timestamp) AT TIME ZONE tz;
EXCEPTION WHEN data_exception THEN
  RAISE EXCEPTION 'can''t read "%" as a time; use a date (2026-12-21), an ISO time, a weekday, today, yesterday, or 3d', said
    USING ERRCODE = 'invalid_datetime_format';
END
$$;
