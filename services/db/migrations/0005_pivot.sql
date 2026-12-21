-- Pivot: a tracker for one person's AI-agent projects.
--
-- Model: Project (with a lifecycle stage) > Track (optional grouping) > Task or
-- Bug, plus Milestones. Agents work over MCP in Sessions, write work-log
-- entries, attach typed references (PRs, commits, docs), hand steps to the
-- human ("needs you") and close work against Done-when checks. Places say
-- where a project's work lives; Artifacts are outputs worth finding again.
--
-- Legacy rows (epic, story; todo/in_progress/in_review) still load, so the
-- Jira importer and old clients keep working: pivot_convert(ws) turns epics
-- into projects and stories into tracks or tasks, and a trigger maps old
-- statuses to new ones.
--
-- Same Data API rules as 0001: CAST(x AS t), no colon before a word.

-- ---------- Projects: lifecycle, brief, rules ----------

ALTER TABLE projects
  ADD COLUMN stage text NOT NULL DEFAULT 'building'
    CHECK (stage IN ('spark', 'exploring', 'building', 'shipped', 'paused', 'abandoned', 'retired')),
  -- Why it was paused or abandoned, what it is waiting for.
  ADD COLUMN stage_note text NOT NULL DEFAULT '' CHECK (length(stage_note) <= 2000),
  ADD COLUMN stage_at timestamptz NOT NULL DEFAULT now(),
  -- A paused project comes back on this day.
  ADD COLUMN wake_on date,
  -- Idle window: the daily standup flags an active project idle this long.
  ADD COLUMN idle_days integer NOT NULL DEFAULT 14 CHECK (idle_days BETWEEN 1 AND 365),
  ADD COLUMN brief text NOT NULL DEFAULT '' CHECK (length(brief) <= 20000),
  -- Standing instructions every agent session reads first.
  ADD COLUMN rules text NOT NULL DEFAULT '' CHECK (length(rules) <= 10000),
  ADD COLUMN created_at timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN active_at timestamptz NOT NULL DEFAULT now();

-- ---------- Tracks and milestones ----------

CREATE TABLE tracks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL DEFAULT app_ws(),
  project_id uuid NOT NULL,
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 300),
  description text NOT NULL DEFAULT '' CHECK (length(description) <= 100000),
  state text NOT NULL DEFAULT 'active' CHECK (state IN ('active', 'done', 'dropped', 'superseded')),
  superseded_by uuid,
  ord double precision NOT NULL DEFAULT 0,
  external jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, id),
  FOREIGN KEY (workspace_id, project_id) REFERENCES projects (workspace_id, id) ON DELETE CASCADE,
  FOREIGN KEY (workspace_id, superseded_by) REFERENCES tracks (workspace_id, id) ON DELETE SET NULL (superseded_by)
);
CREATE INDEX tracks_project ON tracks (workspace_id, project_id, ord);

CREATE TABLE milestones (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL DEFAULT app_ws(),
  project_id uuid NOT NULL,
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  due date,
  state text NOT NULL DEFAULT 'open' CHECK (state IN ('open', 'done', 'dropped')),
  UNIQUE (workspace_id, id),
  UNIQUE (project_id, name),
  FOREIGN KEY (workspace_id, project_id) REFERENCES projects (workspace_id, id) ON DELETE CASCADE
);

-- ---------- Tasks and bugs ----------

ALTER TABLE issues DROP CONSTRAINT issues_status_check;
DROP TRIGGER issues_hierarchy ON issues;

ALTER TABLE issues
  ADD COLUMN track_id uuid,
  ADD COLUMN milestone_id uuid,
  -- needs_you: where the human step happens ("Windows laptop", "Mac").
  ADD COLUMN needs_where text CHECK (length(needs_where) <= 200),
  -- [{"text": "...", "evidence": "..." | null}]; a check is met when it has evidence.
  ADD COLUMN done_when jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(done_when) = 'array'),
  -- Why it was dropped, or why it was closed with unmet checks.
  ADD COLUMN resolution text NOT NULL DEFAULT '' CHECK (length(resolution) <= 2000),
  ADD COLUMN superseded_by uuid,
  ADD FOREIGN KEY (workspace_id, track_id) REFERENCES tracks (workspace_id, id) ON DELETE SET NULL (track_id),
  ADD FOREIGN KEY (workspace_id, milestone_id) REFERENCES milestones (workspace_id, id) ON DELETE SET NULL (milestone_id),
  ADD FOREIGN KEY (workspace_id, superseded_by) REFERENCES issues (workspace_id, id) ON DELETE SET NULL (superseded_by);
UPDATE issues SET status = CASE status
  WHEN 'todo' THEN 'ready' WHEN 'in_progress' THEN 'doing' WHEN 'in_review' THEN 'verify' ELSE status END;
ALTER TABLE issues ADD CONSTRAINT issues_status_check
  CHECK (status IN ('later', 'ready', 'doing', 'needs_you', 'verify', 'done', 'dropped'));
CREATE INDEX issues_track ON issues (workspace_id, track_id);
CREATE INDEX issues_status ON issues (workspace_id, status);

-- Old status names (importer, older clients) map to the new flow. Done needs
-- evidence on every Done-when check, or a resolution saying why not.
CREATE FUNCTION normalize_issue() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  unmet integer;
BEGIN
  NEW.status := CASE NEW.status
    WHEN 'todo' THEN 'ready'
    WHEN 'in_progress' THEN 'doing'
    WHEN 'in_review' THEN 'verify'
    ELSE NEW.status END;
  IF NEW.status <> 'needs_you' THEN
    NEW.needs_where := NULL;
  END IF;
  IF NEW.status = 'done' AND (TG_OP = 'INSERT' OR OLD.status <> 'done') AND NEW.resolution = '' THEN
    SELECT count(*) INTO unmet FROM jsonb_array_elements(NEW.done_when) c
      WHERE COALESCE(trim(c->>'evidence'), '') = '';
    IF unmet > 0 THEN
      RAISE EXCEPTION '% Done-when check(s) on % have no evidence: add evidence, or close with a resolution saying why', unmet, NEW.key
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  IF NEW.status = 'dropped' AND (TG_OP = 'INSERT' OR OLD.status <> 'dropped')
     AND NEW.resolution = '' AND NEW.superseded_by IS NULL AND NEW.external IS NULL THEN
    RAISE EXCEPTION 'Say why % is dropped, or name the task that supersedes it', NEW.key
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;

CREATE TRIGGER issues_normalize BEFORE INSERT OR UPDATE OF status, done_when, resolution ON issues
  FOR EACH ROW EXECUTE FUNCTION normalize_issue();

-- Stage changes: abandoning needs a reason, pausing needs a wake date or a
-- condition. Leaving Paused clears the wake date.
CREATE FUNCTION check_stage() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.stage IS DISTINCT FROM OLD.stage THEN
    NEW.stage_at := now();
    NEW.active_at := now();
    IF OLD.stage = 'paused' AND NEW.wake_on IS NOT DISTINCT FROM OLD.wake_on THEN
      NEW.wake_on := NULL;
    END IF;
  END IF;
  IF NEW.stage = 'abandoned' AND NEW.stage_note = '' THEN
    RAISE EXCEPTION 'Say why % is abandoned', NEW.name USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.stage = 'paused' AND NEW.stage_note = '' AND NEW.wake_on IS NULL THEN
    RAISE EXCEPTION 'Pausing % needs a wake date or a condition', NEW.name USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;

CREATE TRIGGER projects_stage BEFORE INSERT OR UPDATE OF stage, stage_note, wake_on ON projects
  FOR EACH ROW EXECUTE FUNCTION check_stage();

-- The member's time zone decides what "today" is.
ALTER TABLE members ADD COLUMN time_zone text NOT NULL DEFAULT 'UTC' CHECK (length(time_zone) BETWEEN 1 AND 64);

CREATE OR REPLACE FUNCTION member_json(m members) RETURNS jsonb LANGUAGE sql STABLE AS $$
  SELECT jsonb_build_object('id', m.id, 'name', m.name, 'initials', m.initials, 'color', m.color,
    'priorities', m.priorities, 'workStyle', m.work_style, 'persona', m.persona, 'timeZone', m.time_zone)
$$;

-- A project's pulse: its last change to any task. Uses the task's own
-- updated_at, so imported history keeps its age.
CREATE FUNCTION touch_project() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE projects SET active_at = NEW.updated_at
    WHERE id = NEW.project_id AND workspace_id = NEW.workspace_id AND active_at < NEW.updated_at;
  RETURN NEW;
END
$$;

CREATE TRIGGER issues_touch AFTER INSERT OR UPDATE ON issues
  FOR EACH ROW EXECUTE FUNCTION touch_project();

-- ---------- Sessions, work log, references ----------

CREATE TABLE sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL DEFAULT app_ws(),
  project_id uuid,
  member_id uuid NOT NULL,
  agent text NOT NULL DEFAULT '' CHECK (length(agent) <= 200),
  model text NOT NULL DEFAULT '' CHECK (length(model) <= 200),
  repo text NOT NULL DEFAULT '' CHECK (length(repo) <= 500),
  branch text NOT NULL DEFAULT '' CHECK (length(branch) <= 300),
  device text NOT NULL DEFAULT '' CHECK (length(device) <= 200),
  summary text NOT NULL DEFAULT '' CHECK (length(summary) <= 20000),
  cost_usd numeric CHECK (cost_usd >= 0),
  started_at timestamptz NOT NULL DEFAULT now(),
  ended_at timestamptz,
  UNIQUE (workspace_id, id),
  FOREIGN KEY (workspace_id, project_id) REFERENCES projects (workspace_id, id) ON DELETE SET NULL (project_id),
  FOREIGN KEY (workspace_id, member_id) REFERENCES members (workspace_id, id) ON DELETE CASCADE
);
CREATE INDEX sessions_project ON sessions (workspace_id, project_id, started_at DESC);

-- note: written by a person. log: an agent's work-log entry.
ALTER TABLE comments
  ADD COLUMN kind text NOT NULL DEFAULT 'note' CHECK (kind IN ('note', 'log')),
  ADD COLUMN session_id uuid,
  ADD FOREIGN KEY (workspace_id, session_id) REFERENCES sessions (workspace_id, id) ON DELETE SET NULL (session_id);

-- Typed references: pull requests, commits, branches, docs, deploys.
CREATE TABLE issue_refs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL DEFAULT app_ws(),
  issue_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('pr', 'commit', 'branch', 'doc', 'deploy', 'url')),
  url text NOT NULL CHECK (length(url) BETWEEN 1 AND 2000),
  title text NOT NULL DEFAULT '' CHECK (length(title) <= 500),
  session_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (issue_id, kind, url),
  FOREIGN KEY (workspace_id, issue_id) REFERENCES issues (workspace_id, id) ON DELETE CASCADE,
  FOREIGN KEY (workspace_id, session_id) REFERENCES sessions (workspace_id, id) ON DELETE SET NULL (session_id)
);

-- ---------- Places and artifacts ----------

-- Where a project's work lives. Pivot stores pointers, never files.
CREATE TABLE places (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL DEFAULT app_ws(),
  project_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('local', 'git', 'synced', 'cloud', 'site', 'app', 'other')),
  -- A path, URL or remote ("github.com/owner/repo").
  location text NOT NULL CHECK (length(location) BETWEEN 1 AND 2000),
  description text NOT NULL DEFAULT '' CHECK (length(description) <= 2000),
  -- Device name -> path there, for local repos and synced folders.
  paths jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(paths) = 'object'),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, id),
  UNIQUE (project_id, kind, location),
  FOREIGN KEY (workspace_id, project_id) REFERENCES projects (workspace_id, id) ON DELETE CASCADE
);

CREATE TABLE artifacts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL DEFAULT app_ws(),
  project_id uuid NOT NULL,
  issue_id uuid,
  session_id uuid,
  place_id uuid,
  milestone_id uuid,
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 300),
  kind text NOT NULL CHECK (kind IN ('build', 'release', 'doc', 'video', 'image', 'site', 'dataset', 'model', 'other')),
  location text NOT NULL CHECK (length(location) BETWEEN 1 AND 2000),
  description text NOT NULL DEFAULT '' CHECK (length(description) <= 2000),
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'final', 'published', 'superseded')),
  expires_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, id),
  FOREIGN KEY (workspace_id, project_id) REFERENCES projects (workspace_id, id) ON DELETE CASCADE,
  FOREIGN KEY (workspace_id, issue_id) REFERENCES issues (workspace_id, id) ON DELETE SET NULL (issue_id),
  FOREIGN KEY (workspace_id, session_id) REFERENCES sessions (workspace_id, id) ON DELETE SET NULL (session_id),
  FOREIGN KEY (workspace_id, place_id) REFERENCES places (workspace_id, id) ON DELETE SET NULL (place_id),
  FOREIGN KEY (workspace_id, milestone_id) REFERENCES milestones (workspace_id, id) ON DELETE SET NULL (milestone_id)
);
CREATE INDEX artifacts_project ON artifacts (workspace_id, project_id, created_at DESC);

-- ---------- Today ----------

CREATE TABLE day_plan (
  workspace_id uuid NOT NULL DEFAULT app_ws(),
  day date NOT NULL,
  issue_id uuid NOT NULL,
  slot text NOT NULL CHECK (slot IN ('must', 'stretch')),
  ord integer NOT NULL DEFAULT 0,
  -- Days this item has been carried over unfinished.
  carried integer NOT NULL DEFAULT 0 CHECK (carried >= 0),
  PRIMARY KEY (workspace_id, day, issue_id),
  FOREIGN KEY (workspace_id, issue_id) REFERENCES issues (workspace_id, id) ON DELETE CASCADE
);

-- ---------- MCP access tokens ----------

-- Personal access tokens for MCP clients. Only a SHA-256 of the token is
-- stored; the token itself is shown once.
CREATE TABLE api_tokens (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL DEFAULT app_ws() REFERENCES workspaces ON DELETE CASCADE,
  member_id uuid NOT NULL,
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 100),
  token_hash text NOT NULL UNIQUE,
  scope text NOT NULL DEFAULT 'write' CHECK (scope IN ('read', 'write')),
  created_at timestamptz NOT NULL DEFAULT now(),
  last_used_at timestamptz,
  revoked_at timestamptz,
  FOREIGN KEY (workspace_id, member_id) REFERENCES members (workspace_id, id) ON DELETE CASCADE
);

-- ---------- JSON shapes (web/src/data/types.ts) ----------

CREATE OR REPLACE FUNCTION project_json(p projects) RETURNS jsonb LANGUAGE sql STABLE AS $$
  SELECT jsonb_build_object('id', p.id, 'key', p.key, 'name', p.name, 'nextNumber', p.next_number,
    'stage', p.stage, 'stageNote', p.stage_note, 'stageAt', iso(p.stage_at),
    'wakeOn', p.wake_on, 'idleDays', p.idle_days, 'brief', p.brief, 'rules', p.rules,
    'createdAt', iso(p.created_at), 'activeAt', iso(p.active_at))
$$;

CREATE FUNCTION track_json(t tracks) RETURNS jsonb LANGUAGE sql STABLE AS $$
  SELECT jsonb_build_object('id', t.id, 'projectId', t.project_id, 'name', t.name,
    'description', t.description, 'state', t.state, 'supersededBy', t.superseded_by, 'order', t.ord)
$$;

CREATE FUNCTION milestone_json(m milestones) RETURNS jsonb LANGUAGE sql STABLE AS $$
  SELECT jsonb_build_object('id', m.id, 'projectId', m.project_id, 'name', m.name,
    'due', m.due, 'state', m.state)
$$;

CREATE OR REPLACE FUNCTION issue_json(i issues) RETURNS jsonb LANGUAGE sql STABLE AS $$
  SELECT jsonb_build_object(
    'id', i.id, 'projectId', i.project_id, 'key', i.key, 'type', i.type,
    'summary', i.summary, 'description', i.description, 'status', i.status,
    'priority', i.priority, 'assigneeId', i.assignee_id, 'reporterId', i.reporter_id,
    'trackId', i.track_id, 'milestoneId', i.milestone_id, 'needsWhere', i.needs_where,
    'doneWhen', i.done_when, 'resolution', i.resolution, 'supersededBy', i.superseded_by,
    'labels', to_jsonb(i.labels), 'rank', i.rank,
    'createdAt', iso(i.created_at), 'updatedAt', iso(i.updated_at))
    || CASE WHEN i.external IS NULL THEN '{}' ELSE jsonb_build_object('external', jsonb_build_object(
      'source', i.external->'source', 'key', i.external->'key', 'url', i.external->'url',
      'attachments', COALESCE(i.external->'attachments', '0'))) END
$$;

CREATE OR REPLACE FUNCTION comment_json(c comments) RETURNS jsonb LANGUAGE sql STABLE AS $$
  SELECT jsonb_build_object(
    'id', c.id, 'issueId', c.issue_id, 'authorId', c.author_id, 'body', c.body,
    'kind', c.kind, 'sessionId', c.session_id, 'createdAt', iso(c.created_at))
$$;

CREATE FUNCTION session_json(s sessions) RETURNS jsonb LANGUAGE sql STABLE AS $$
  SELECT jsonb_build_object('id', s.id, 'projectId', s.project_id, 'memberId', s.member_id,
    'agent', s.agent, 'model', s.model, 'repo', s.repo, 'branch', s.branch, 'device', s.device,
    'summary', s.summary, 'costUsd', s.cost_usd, 'startedAt', iso(s.started_at), 'endedAt', iso(s.ended_at))
$$;

CREATE FUNCTION ref_json(r issue_refs) RETURNS jsonb LANGUAGE sql STABLE AS $$
  SELECT jsonb_build_object('id', r.id, 'issueId', r.issue_id, 'kind', r.kind, 'url', r.url,
    'title', r.title, 'sessionId', r.session_id, 'createdAt', iso(r.created_at))
$$;

CREATE FUNCTION place_json(p places) RETURNS jsonb LANGUAGE sql STABLE AS $$
  SELECT jsonb_build_object('id', p.id, 'projectId', p.project_id, 'kind', p.kind,
    'location', p.location, 'description', p.description, 'paths', p.paths)
$$;

CREATE FUNCTION artifact_json(a artifacts) RETURNS jsonb LANGUAGE sql STABLE AS $$
  SELECT jsonb_build_object('id', a.id, 'projectId', a.project_id, 'issueId', a.issue_id,
    'sessionId', a.session_id, 'placeId', a.place_id, 'milestoneId', a.milestone_id,
    'name', a.name, 'kind', a.kind, 'location', a.location, 'description', a.description,
    'status', a.status, 'expiresAt', iso(a.expires_at), 'createdAt', iso(a.created_at))
$$;

-- ---------- Converting legacy rows ----------

-- A free project key for a name: initials of several words, else the first
-- letters; a number is added when taken.
CREATE FUNCTION pivot_key(ws uuid, name text) RETURNS text LANGUAGE plpgsql AS $$
DECLARE
  words text[] := regexp_split_to_array(upper(trim(regexp_replace(name, '[^A-Za-z0-9 ]', ' ', 'g'))), '\s+');
  base text;
  k text;
  n integer := 1;
BEGIN
  IF array_length(words, 1) >= 2 THEN
    base := '';
    FOR i IN 1 .. least(array_length(words, 1), 4) LOOP
      base := base || left(words[i], 1);
    END LOOP;
  ELSE
    base := left(COALESCE(words[1], ''), 4);
  END IF;
  base := regexp_replace(base, '^[^A-Z]+', '');
  IF length(base) < 2 THEN
    base := left('P' || base || 'X', 2);
  END IF;
  k := base;
  WHILE EXISTS (SELECT 1 FROM projects WHERE workspace_id = ws AND key = k) LOOP
    n := n + 1;
    k := left(base, 10 - length(CAST(n AS text))) || n;
  END LOOP;
  RETURN k;
END
$$;

-- Turn a workspace's legacy hierarchy into Pivot's: each epic becomes a
-- project (same id, so a re-import finds it again), each story with children
-- a track (same id), other stories tasks. Imported titles lose their
-- "(Later)" and "1.4:" prefixes to the Later state and milestones, and the
-- epic's labels (which only named the project) are dropped. Idempotent.
CREATE FUNCTION pivot_convert(ws uuid) RETURNS integer LANGUAGE plpgsql AS $$
DECLARE
  e issues;
  s issues;
  converted integer := 0;
  notes text;
BEGIN
  FOR e IN SELECT * FROM issues WHERE workspace_id = ws AND type = 'epic' ORDER BY rank LOOP
    SELECT string_agg(c.body, E'\n\n' ORDER BY c.created_at) INTO notes
      FROM comments c WHERE c.issue_id = e.id;
    IF EXISTS (SELECT 1 FROM projects WHERE id = e.id) THEN
      UPDATE projects SET name = e.summary,
        brief = CASE WHEN brief = '' THEN e.description ELSE brief END
        WHERE id = e.id;
    ELSE
      INSERT INTO projects (id, workspace_id, key, name, stage, brief, created_at, active_at, external)
      VALUES (e.id, ws, pivot_key(ws, e.summary), e.summary,
        CASE WHEN e.status = 'done' THEN 'retired' WHEN e.status = 'dropped' THEN 'abandoned' ELSE 'building' END,
        left(e.description || COALESCE(E'\n\n## Notes\n\n' || notes, ''), 20000),
        e.created_at, e.updated_at, e.external);
    END IF;
    -- Children follow the epic into its project.
    UPDATE issues SET project_id = e.id
      WHERE workspace_id = ws AND (parent_id = e.id
        OR parent_id IN (SELECT id FROM issues WHERE workspace_id = ws AND parent_id = e.id));
    UPDATE issues SET labels = ARRAY(SELECT unnest(labels) EXCEPT SELECT unnest(e.labels))
      WHERE workspace_id = ws AND project_id = e.id AND labels && e.labels;
    UPDATE issues SET parent_id = NULL WHERE workspace_id = ws AND parent_id = e.id AND type IN ('task', 'bug');
    DELETE FROM issues WHERE id = e.id;
    converted := converted + 1;
  END LOOP;

  FOR s IN SELECT * FROM issues WHERE workspace_id = ws AND type = 'story' ORDER BY rank LOOP
    IF EXISTS (SELECT 1 FROM issues WHERE workspace_id = ws AND parent_id = s.id) THEN
      SELECT string_agg(c.body, E'\n\n' ORDER BY c.created_at) INTO notes
        FROM comments c WHERE c.issue_id = s.id;
      INSERT INTO tracks (id, workspace_id, project_id, name, description, state, ord, external, created_at)
      VALUES (s.id, ws, s.project_id, s.summary,
        left(s.description || COALESCE(E'\n\n## Notes\n\n' || notes, ''), 100000),
        CASE s.status WHEN 'done' THEN 'done' WHEN 'dropped' THEN 'dropped' ELSE 'active' END,
        s.rank, s.external, s.created_at)
      ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, project_id = EXCLUDED.project_id;
      UPDATE issues SET track_id = s.id, project_id = s.project_id, parent_id = NULL,
          type = CASE WHEN type = 'bug' THEN 'bug' ELSE 'task' END
        WHERE workspace_id = ws AND parent_id = s.id;
      DELETE FROM issues WHERE id = s.id;
    ELSE
      UPDATE issues SET type = 'task', parent_id = NULL WHERE id = s.id;
    END IF;
    converted := converted + 1;
  END LOOP;

  -- Anything still hanging off a task or bug stands alone.
  UPDATE issues SET parent_id = NULL WHERE workspace_id = ws AND parent_id IS NOT NULL;

  -- Imported conventions.
  UPDATE issues SET status = CASE WHEN status IN ('done', 'dropped') THEN status ELSE 'later' END,
      summary = COALESCE(NULLIF(trim(regexp_replace(summary, '^\(later\)\s*', '', 'i')), ''), summary),
      labels = array_remove(labels, 'later')
    WHERE workspace_id = ws AND external IS NOT NULL
      AND (summary ~* '^\(later\)' OR 'later' = ANY (labels));
  INSERT INTO milestones (workspace_id, project_id, name)
    SELECT DISTINCT ws, i.project_id, substring(i.summary FROM '^([0-9]+(\.[0-9]+)+)\s*[-:]\s')
    FROM issues i
    WHERE i.workspace_id = ws AND i.external IS NOT NULL AND i.summary ~ '^[0-9]+(\.[0-9]+)+\s*[-:]\s'
  ON CONFLICT (project_id, name) DO NOTHING;
  UPDATE issues i SET milestone_id = m.id,
      summary = trim(regexp_replace(i.summary, '^[0-9]+(\.[0-9]+)+\s*[-:]\s*', ''))
    FROM milestones m
    WHERE i.workspace_id = ws AND i.external IS NOT NULL AND m.project_id = i.project_id
      AND m.name = substring(i.summary FROM '^([0-9]+(\.[0-9]+)+)\s*[-:]\s')
      AND length(trim(regexp_replace(i.summary, '^[0-9]+(\.[0-9]+)+\s*[-:]\s*', ''))) > 0;
  RETURN converted;
END
$$;

-- Fold one project into another: its tracks move over, and its loose tasks
-- go to a new track named after it. Keys keep their numbers.
CREATE FUNCTION pivot_merge(ws uuid, src uuid, dst uuid) RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  sname text;
  tr uuid;
BEGIN
  IF src = dst THEN
    RAISE EXCEPTION 'Can''t merge a project into itself' USING ERRCODE = 'check_violation';
  END IF;
  SELECT name INTO sname FROM projects WHERE id = src AND workspace_id = ws;
  IF sname IS NULL OR NOT EXISTS (SELECT 1 FROM projects WHERE id = dst AND workspace_id = ws) THEN
    RAISE EXCEPTION 'Project not found' USING ERRCODE = 'no_data_found';
  END IF;
  IF EXISTS (SELECT 1 FROM issues WHERE project_id = src AND track_id IS NULL) THEN
    INSERT INTO tracks (workspace_id, project_id, name, ord)
      VALUES (ws, dst, sname, COALESCE((SELECT max(ord) + 1 FROM tracks WHERE project_id = dst), 0))
      RETURNING id INTO tr;
  END IF;
  UPDATE tracks SET project_id = dst WHERE project_id = src;
  UPDATE milestones m SET project_id = dst WHERE m.project_id = src
    AND NOT EXISTS (SELECT 1 FROM milestones d WHERE d.project_id = dst AND d.name = m.name);
  UPDATE issues i SET milestone_id = d.id
    FROM milestones m, milestones d
    WHERE i.project_id = src AND i.milestone_id = m.id AND m.project_id = src
      AND d.project_id = dst AND d.name = m.name;
  UPDATE issues i SET project_id = dst, track_id = COALESCE(i.track_id, tr),
      key = CASE WHEN EXISTS (SELECT 1 FROM issues o WHERE o.project_id = dst AND o.key = i.key)
        THEN i.key || 'M' ELSE i.key END
    WHERE i.project_id = src;
  UPDATE places SET project_id = dst WHERE project_id = src
    AND NOT EXISTS (SELECT 1 FROM places d WHERE d.project_id = dst AND d.kind = places.kind AND d.location = places.location);
  UPDATE artifacts SET project_id = dst WHERE project_id = src;
  UPDATE sessions SET project_id = dst WHERE project_id = src;
  UPDATE projects SET brief = left(projects.brief || CASE WHEN s.brief = '' THEN '' ELSE E'\n\n## ' || s.name || E'\n\n' || s.brief END, 20000),
      rules = left(projects.rules || CASE WHEN s.rules = '' THEN '' ELSE E'\n' || s.rules END, 10000)
    FROM projects s WHERE projects.id = dst AND s.id = src;
  DELETE FROM projects WHERE id = src;
END
$$;

DO $$
DECLARE
  w uuid;
BEGIN
  FOR w IN SELECT id FROM workspaces LOOP
    PERFORM pivot_convert(w);
  END LOOP;
END
$$;

-- ---------- Access ----------

GRANT SELECT, INSERT, UPDATE, DELETE ON tracks, milestones, sessions, issue_refs, places, artifacts, day_plan, api_tokens TO relay_app;

ALTER TABLE tracks ENABLE ROW LEVEL SECURITY;
CREATE POLICY ws ON tracks USING (workspace_id = app_ws()) WITH CHECK (workspace_id = app_ws());
ALTER TABLE milestones ENABLE ROW LEVEL SECURITY;
CREATE POLICY ws ON milestones USING (workspace_id = app_ws()) WITH CHECK (workspace_id = app_ws());
ALTER TABLE sessions ENABLE ROW LEVEL SECURITY;
CREATE POLICY ws ON sessions USING (workspace_id = app_ws()) WITH CHECK (workspace_id = app_ws());
ALTER TABLE issue_refs ENABLE ROW LEVEL SECURITY;
CREATE POLICY ws ON issue_refs USING (workspace_id = app_ws()) WITH CHECK (workspace_id = app_ws());
ALTER TABLE places ENABLE ROW LEVEL SECURITY;
CREATE POLICY ws ON places USING (workspace_id = app_ws()) WITH CHECK (workspace_id = app_ws());
ALTER TABLE artifacts ENABLE ROW LEVEL SECURITY;
CREATE POLICY ws ON artifacts USING (workspace_id = app_ws()) WITH CHECK (workspace_id = app_ws());
ALTER TABLE day_plan ENABLE ROW LEVEL SECURITY;
CREATE POLICY ws ON day_plan USING (workspace_id = app_ws()) WITH CHECK (workspace_id = app_ws());
ALTER TABLE api_tokens ENABLE ROW LEVEL SECURITY;
CREATE POLICY ws ON api_tokens USING (workspace_id = app_ws()) WITH CHECK (workspace_id = app_ws());
