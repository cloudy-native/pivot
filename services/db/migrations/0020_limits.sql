-- Limits for a stack that strangers can sign up to (docs/design.md, Limits).
--
-- 1. Every text field that people or agents write has a length cap, so nothing can store a megabyte name. They are
--    NOT VALID: Postgres checks them on every new or changed row, not on rows written before.
-- 2. Each workspace has a plan. 'own' (your own stack) has no quotas; 'free' (a hosted trial) caps how much one
--    workspace can store. A new workspace gets the column's default, which the ops Lambda sets from PIVOT_PLAN on
--    each deploy.
--
-- Same Data API rules as 0001: CAST(x AS t), no colon before a word.

ALTER TABLE projects ADD CONSTRAINT projects_name_check CHECK (length(name) BETWEEN 1 AND 200) NOT VALID;
ALTER TABLE workspaces ADD CONSTRAINT workspaces_name_check CHECK (length(name) BETWEEN 1 AND 300) NOT VALID;
ALTER TABLE members ADD CONSTRAINT members_name_check CHECK (length(name) BETWEEN 1 AND 200) NOT VALID;
ALTER TABLE members ADD CONSTRAINT members_initials_check CHECK (length(initials) <= 8) NOT VALID;
ALTER TABLE members ADD CONSTRAINT members_color_check CHECK (length(color) <= 32) NOT VALID;
ALTER TABLE members ADD CONSTRAINT members_email_check CHECK (length(email) <= 320) NOT VALID;
ALTER TABLE sprints ADD CONSTRAINT sprints_name_check CHECK (length(name) <= 300) NOT VALID;
ALTER TABLE sprints ADD CONSTRAINT sprints_goal_check CHECK (length(goal) <= 4000) NOT VALID;
ALTER TABLE places ADD CONSTRAINT places_paths_size_check CHECK (length(CAST(paths AS text)) <= 4000) NOT VALID;
ALTER TABLE issues ADD CONSTRAINT issues_done_when_size_check
  CHECK (jsonb_array_length(done_when) <= 30 AND length(CAST(done_when AS text)) <= 40000) NOT VALID;

-- At most 20 labels on a task, each 1 to 50 characters.
CREATE FUNCTION labels_fit(labels text[]) RETURNS boolean LANGUAGE sql IMMUTABLE AS $$
  SELECT cardinality(labels) <= 20 AND NOT EXISTS (SELECT 1 FROM unnest(labels) l WHERE length(l) NOT BETWEEN 1 AND 50)
$$;
ALTER TABLE issues ADD CONSTRAINT issues_labels_check CHECK (labels_fit(labels)) NOT VALID;

-- ---------- Plans and quotas ----------

ALTER TABLE workspaces ADD COLUMN plan text NOT NULL DEFAULT 'own' CHECK (plan IN ('own', 'free'));

-- The most of one thing a plan allows, or NULL for no limit. 'projects' counts active ones (Exploring, Building,
-- Shipped), never demo projects; 'tasks' leaves out the demo projects' tasks; the rest count per task or project.
CREATE FUNCTION plan_limit(plan text, what text) RETURNS integer LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE WHEN plan = 'free' THEN CASE what
    WHEN 'projects' THEN 3
    WHEN 'tasks' THEN 300
    WHEN 'entries per task' THEN 200
    WHEN 'links per task' THEN 50
    WHEN 'places' THEN 20
    WHEN 'artifacts' THEN 200
    WHEN 'tracks and milestones' THEN 100
    WHEN 'agent connections' THEN 3
  END END
$$;

-- BEFORE INSERT (and a project's change of stage): refuse a row past the workspace's quota. SQLSTATE 53400
-- (configuration_limit_exceeded) reaches the caller as 403 with this message. Runs as the caller, so row-level
-- security already confines the counts to one workspace.
CREATE FUNCTION enforce_quota() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  what text := TG_ARGV[0];
  most integer;
  n bigint;
BEGIN
  most := plan_limit((SELECT w.plan FROM workspaces w WHERE w.id = NEW.workspace_id), what);
  IF most IS NULL THEN
    RETURN NEW;
  END IF;
  IF what = 'projects' THEN
    IF NEW.demo OR NEW.stage NOT IN ('exploring', 'building', 'shipped') THEN
      RETURN NEW;
    END IF;
    SELECT count(*) INTO n FROM projects p
    WHERE p.workspace_id = NEW.workspace_id AND p.id <> NEW.id AND NOT p.demo
      AND p.stage IN ('exploring', 'building', 'shipped');
  ELSIF what = 'tasks' THEN
    IF (SELECT p.demo FROM projects p WHERE p.id = NEW.project_id) THEN
      RETURN NEW;
    END IF;
    SELECT count(*) INTO n FROM issues i JOIN projects p ON p.id = i.project_id
    WHERE i.workspace_id = NEW.workspace_id AND NOT p.demo;
  ELSIF what = 'entries per task' THEN
    SELECT count(*) INTO n FROM comments c WHERE c.issue_id = NEW.issue_id;
  ELSIF what = 'links per task' AND TG_TABLE_NAME = 'issue_refs' THEN
    SELECT count(*) INTO n FROM issue_refs r WHERE r.issue_id = NEW.issue_id;
  ELSIF what = 'links per task' THEN
    SELECT count(*) INTO n FROM issue_links l WHERE l.from_id = NEW.from_id;
  ELSIF what = 'places' THEN
    SELECT count(*) INTO n FROM places x WHERE x.workspace_id = NEW.workspace_id;
  ELSIF what = 'artifacts' THEN
    SELECT count(*) INTO n FROM artifacts x WHERE x.workspace_id = NEW.workspace_id;
  ELSIF what = 'tracks and milestones' THEN
    SELECT (SELECT count(*) FROM tracks t WHERE t.project_id = NEW.project_id)
         + (SELECT count(*) FROM milestones m WHERE m.project_id = NEW.project_id) INTO n;
  ELSIF what = 'agent connections' THEN
    -- Personal tokens and OAuth sign-ins that still work; an OAuth request that never finished doesn't count.
    IF NEW.client_id IS NOT NULL AND NEW.token_hash IS NULL THEN
      RETURN NEW;
    END IF;
    SELECT count(*) INTO n FROM api_tokens t
    WHERE t.workspace_id = NEW.workspace_id AND t.id <> NEW.id AND t.revoked_at IS NULL AND t.token_hash IS NOT NULL
      AND (t.refresh_expires_at IS NULL OR t.refresh_expires_at > now());
  END IF;
  IF n >= most THEN
    RAISE EXCEPTION 'Free Pivot allows % %. Remove some, or move to your own Pivot stack.', most, what
      USING ERRCODE = '53400';
  END IF;
  RETURN NEW;
END
$$;

CREATE TRIGGER enforce_quota BEFORE INSERT OR UPDATE OF stage ON projects
  FOR EACH ROW EXECUTE FUNCTION enforce_quota('projects');
CREATE TRIGGER enforce_quota BEFORE INSERT ON issues FOR EACH ROW EXECUTE FUNCTION enforce_quota('tasks');
CREATE TRIGGER enforce_quota BEFORE INSERT ON comments FOR EACH ROW EXECUTE FUNCTION enforce_quota('entries per task');
CREATE TRIGGER enforce_quota BEFORE INSERT ON issue_refs FOR EACH ROW EXECUTE FUNCTION enforce_quota('links per task');
CREATE TRIGGER enforce_quota BEFORE INSERT ON issue_links FOR EACH ROW EXECUTE FUNCTION enforce_quota('links per task');
CREATE TRIGGER enforce_quota BEFORE INSERT ON places FOR EACH ROW EXECUTE FUNCTION enforce_quota('places');
CREATE TRIGGER enforce_quota BEFORE INSERT ON artifacts FOR EACH ROW EXECUTE FUNCTION enforce_quota('artifacts');
CREATE TRIGGER enforce_quota BEFORE INSERT ON tracks FOR EACH ROW EXECUTE FUNCTION enforce_quota('tracks and milestones');
CREATE TRIGGER enforce_quota BEFORE INSERT ON milestones FOR EACH ROW EXECUTE FUNCTION enforce_quota('tracks and milestones');
-- An OAuth sign-in becomes a connection when its code is swapped for a token (an UPDATE).
CREATE TRIGGER enforce_quota BEFORE INSERT OR UPDATE OF token_hash ON api_tokens
  FOR EACH ROW EXECUTE FUNCTION enforce_quota('agent connections');
