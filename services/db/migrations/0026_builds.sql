-- Builds a task waits for: a GitHub Actions workflow in a repository, run on a
-- commit, on a branch or tag, or one exact run. A task with one that hasn't
-- passed is blocked. What GitHub says is read in services/github; what it means
-- is in db/src/pivot/builds.rs.
--
-- Same Data API rules as 0001: CAST(x AS t), no colon before a word.

CREATE TABLE builds (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL DEFAULT app_ws(),
  issue_id uuid NOT NULL,
  -- "owner/repo", lower case.
  repo text NOT NULL CHECK (length(repo) <= 200),
  -- The workflow's file, such as release.yml. Empty for an exact run.
  workflow text NOT NULL DEFAULT '' CHECK (length(workflow) <= 200),
  kind text NOT NULL CHECK (kind IN ('commit', 'ref', 'run')),
  -- The commit, the branch or tag, or the run's number.
  target text NOT NULL CHECK (length(target) BETWEEN 1 AND 250),
  -- unseen: the app can't read it.
  state text NOT NULL DEFAULT 'waiting' CHECK (state IN ('waiting', 'running', 'passed', 'failed', 'unseen')),
  -- The run that decided, and which try of it.
  run_id bigint,
  attempt integer,
  -- The job that failed.
  job text NOT NULL DEFAULT '' CHECK (length(job) <= 200),
  -- The failure that moved the task to Needs you ("run/attempt"), so that it does so once.
  told text NOT NULL DEFAULT '',
  -- While the task is there for it: what it says, and the status to go back to.
  step text,
  back text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (issue_id, repo, workflow, kind, target),
  FOREIGN KEY (workspace_id, issue_id) REFERENCES issues (workspace_id, id) ON DELETE CASCADE
);
CREATE INDEX builds_open ON builds (workspace_id, issue_id) WHERE state <> 'passed';

GRANT SELECT, INSERT, UPDATE, DELETE ON builds TO pivot_app;
ALTER TABLE builds ENABLE ROW LEVEL SECURITY;
CREATE POLICY ws ON builds USING (workspace_id = app_ws()) WITH CHECK (workspace_id = app_ws());

-- "release.yml on v1.4.0", "ci.yml on 1a2b3c4", "run 123".
CREATE FUNCTION build_name(workflow text, kind text, target text) RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE kind WHEN 'run' THEN 'run ' || target
    WHEN 'commit' THEN workflow || ' on ' || left(target, 7) ELSE workflow || ' on ' || target END
$$;

CREATE FUNCTION build_json(b builds) RETURNS jsonb LANGUAGE sql STABLE AS $$
  SELECT jsonb_build_object('id', b.id, 'issueId', b.issue_id, 'name', build_name(b.workflow, b.kind, b.target),
    'repository', b.repo, 'workflow', b.workflow, 'kind', b.kind, 'target', b.target, 'state', b.state, 'job', b.job,
    'url', 'https://github.com/' || b.repo || '/actions/' || CASE
      WHEN b.run_id IS NOT NULL THEN 'runs/' || b.run_id
      WHEN b.kind = 'run' THEN 'runs/' || b.target
      ELSE 'workflows/' || b.workflow END)
$$;

-- History and undo know builds: the functions of 0013 and 0010, with builds added.
CREATE OR REPLACE FUNCTION record_change() RETURNS trigger LANGUAGE plpgsql AS $$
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
  ELSIF TG_TABLE_NAME IN ('comments', 'issue_refs', 'issue_links', 'builds') THEN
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
    ELSIF TG_TABLE_NAME = 'builds' THEN
      c.title := build_name(r->>'workflow', r->>'kind', r->>'target') || ' in ' || (r->>'repo');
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

CREATE TRIGGER record_change AFTER INSERT OR DELETE ON builds FOR EACH ROW EXECUTE FUNCTION record_change('build');
-- How it ended. That it waits or runs isn't worth an entry.
CREATE TRIGGER record_end AFTER UPDATE ON builds FOR EACH ROW
  WHEN (NEW.state IN ('passed', 'failed') AND NEW.state <> OLD.state)
  EXECUTE FUNCTION record_change('build', 'state=state');

CREATE OR REPLACE FUNCTION trash_issue(target uuid) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  DELETE FROM issue_trash WHERE workspace_id = app_ws() AND deleted_at < now() - interval '30 days';
  INSERT INTO issue_trash (issue_id, project_id, data)
    SELECT i.id, i.project_id, jsonb_build_object(
      'issue', to_jsonb(i),
      'comments', (SELECT COALESCE(jsonb_agg(to_jsonb(c)), '[]') FROM comments c WHERE c.issue_id = i.id),
      'refs', (SELECT COALESCE(jsonb_agg(to_jsonb(r)), '[]') FROM issue_refs r WHERE r.issue_id = i.id),
      'links', (SELECT COALESCE(jsonb_agg(to_jsonb(l)), '[]') FROM issue_links l WHERE i.id IN (l.from_id, l.to_id)),
      'builds', (SELECT COALESCE(jsonb_agg(to_jsonb(b)), '[]') FROM builds b WHERE b.issue_id = i.id),
      'days', (SELECT COALESCE(jsonb_agg(to_jsonb(d)), '[]') FROM day_plan d WHERE d.issue_id = i.id),
      'artifacts', (SELECT COALESCE(jsonb_agg(a.id), '[]') FROM artifacts a WHERE a.issue_id = i.id),
      'supersedes', (SELECT COALESCE(jsonb_agg(s.id), '[]') FROM issues s WHERE s.superseded_by = i.id),
      'children', (SELECT COALESCE(jsonb_agg(k.id), '[]') FROM issues k WHERE k.parent_id = i.id))
    FROM issues i WHERE i.id = target AND i.workspace_id = app_ws()
  ON CONFLICT (workspace_id, issue_id) DO UPDATE
    SET project_id = EXCLUDED.project_id, data = EXCLUDED.data, deleted_at = now();
  DELETE FROM issues WHERE id = target AND workspace_id = app_ws();
END
$$;

CREATE OR REPLACE FUNCTION restore_issue_trash(target uuid) RETURNS boolean LANGUAGE plpgsql AS $$
DECLARE
  d jsonb;
  i jsonb;
BEGIN
  DELETE FROM issue_trash WHERE issue_id = target AND workspace_id = app_ws() RETURNING data INTO d;
  IF d IS NULL THEN
    RETURN false;
  END IF;
  i := d->'issue' || jsonb_build_object(
    'updated_at', now(),
    'track_id', (SELECT id FROM tracks WHERE id = CAST(d->'issue'->>'track_id' AS uuid)),
    'milestone_id', (SELECT id FROM milestones WHERE id = CAST(d->'issue'->>'milestone_id' AS uuid)),
    'sprint_id', (SELECT id FROM sprints WHERE id = CAST(d->'issue'->>'sprint_id' AS uuid)),
    'parent_id', (SELECT id FROM issues WHERE id = CAST(d->'issue'->>'parent_id' AS uuid)),
    'superseded_by', (SELECT id FROM issues WHERE id = CAST(d->'issue'->>'superseded_by' AS uuid)));
  IF i->>'status' = 'dropped' AND i->>'resolution' = '' AND i->>'superseded_by' IS NULL THEN
    i := i || jsonb_build_object('resolution', 'Superseded by a task that was deleted');
  END IF;
  PERFORM insert_saved('issues', jsonb_build_array(i));

  PERFORM insert_saved('comments', (SELECT COALESCE(jsonb_agg(c || jsonb_build_object('session_id',
      (SELECT id FROM sessions WHERE id = CAST(c->>'session_id' AS uuid)))), '[]')
    FROM jsonb_array_elements(d->'comments') c));
  PERFORM insert_saved('issue_refs', (SELECT COALESCE(jsonb_agg(r || jsonb_build_object('session_id',
      (SELECT id FROM sessions WHERE id = CAST(r->>'session_id' AS uuid)))), '[]')
    FROM jsonb_array_elements(d->'refs') r));
  PERFORM insert_saved('issue_links', (SELECT COALESCE(jsonb_agg(l), '[]')
    FROM jsonb_array_elements(d->'links') l
    WHERE EXISTS (SELECT 1 FROM issues x WHERE x.id = CAST(l->>'from_id' AS uuid))
      AND EXISTS (SELECT 1 FROM issues x WHERE x.id = CAST(l->>'to_id' AS uuid))));
  PERFORM insert_saved('day_plan', d->'days');
  PERFORM insert_saved('builds', COALESCE(d->'builds', '[]'));

  UPDATE artifacts SET issue_id = target
    WHERE issue_id IS NULL AND id IN (SELECT CAST(x AS uuid) FROM jsonb_array_elements_text(d->'artifacts') x);
  UPDATE issues SET superseded_by = target
    WHERE superseded_by IS NULL AND id IN (SELECT CAST(x AS uuid) FROM jsonb_array_elements_text(d->'supersedes') x);
  UPDATE issues SET parent_id = target
    WHERE parent_id IS NULL AND id IN (SELECT CAST(x AS uuid) FROM jsonb_array_elements_text(d->'children') x);
  RETURN true;
END
$$;
