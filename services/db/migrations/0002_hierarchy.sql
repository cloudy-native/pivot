-- Work hierarchy: epic -> story -> task or bug. issues.epic_id becomes
-- issues.parent_id; a trigger enforces the parent's type. Orphans (no parent)
-- are allowed. Messages are shown to people as-is (SQLSTATE 23514 -> 400).
--
-- Same Data API rules as 0001: CAST(x AS t), no colon before a word.

ALTER TABLE issues RENAME COLUMN epic_id TO parent_id;

-- Existing data: tasks and bugs hung straight off an epic move under that
-- epic's first story; anything still at the wrong level is orphaned.
UPDATE issues c SET parent_id = (
    SELECT s.id FROM issues s
    WHERE s.workspace_id = c.workspace_id AND s.parent_id = c.parent_id AND s.type = 'story'
    ORDER BY s.rank LIMIT 1)
  FROM issues p
  WHERE p.id = c.parent_id AND p.type = 'epic' AND c.type IN ('task', 'bug');

UPDATE issues c SET parent_id = NULL
  FROM issues p
  WHERE p.id = c.parent_id
    AND p.type IS DISTINCT FROM (CASE c.type WHEN 'story' THEN 'epic' WHEN 'task' THEN 'story' WHEN 'bug' THEN 'story' END);

CREATE INDEX issues_parent ON issues (workspace_id, parent_id);

-- The parent type each type needs (NULL: cannot have a parent).
CREATE FUNCTION parent_type(t text) RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE t WHEN 'story' THEN 'epic' WHEN 'task' THEN 'story' WHEN 'bug' THEN 'story' END
$$;

CREATE FUNCTION check_hierarchy() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  want text := parent_type(NEW.type);
  ptype text;
  pproject uuid;
BEGIN
  IF NEW.parent_id IS NOT NULL THEN
    IF want IS NULL THEN
      RAISE EXCEPTION 'An epic can''t have a parent' USING ERRCODE = 'check_violation';
    END IF;
    SELECT p.type, p.project_id INTO ptype, pproject
      FROM issues p WHERE p.id = NEW.parent_id AND p.workspace_id = NEW.workspace_id;
    -- A missing parent is left to the foreign key.
    IF ptype IS NOT NULL AND ptype <> want THEN
      RAISE EXCEPTION 'A %''s parent must be %', NEW.type,
        CASE want WHEN 'epic' THEN 'an epic' ELSE 'a story' END
        USING ERRCODE = 'check_violation';
    END IF;
    IF pproject IS NOT NULL AND pproject <> NEW.project_id THEN
      RAISE EXCEPTION 'The parent must be in the same project' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.type <> OLD.type AND EXISTS (
      SELECT 1 FROM issues c
      WHERE c.parent_id = NEW.id AND c.workspace_id = NEW.workspace_id
        AND parent_type(c.type) IS DISTINCT FROM NEW.type) THEN
    RAISE EXCEPTION '% has child issues, so it must stay %', NEW.key,
      CASE OLD.type WHEN 'epic' THEN 'an epic' ELSE 'a ' || OLD.type END
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;

CREATE TRIGGER issues_hierarchy BEFORE INSERT OR UPDATE OF type, parent_id, project_id ON issues
  FOR EACH ROW EXECUTE FUNCTION check_hierarchy();

CREATE OR REPLACE FUNCTION issue_json(i issues) RETURNS jsonb LANGUAGE sql STABLE AS $$
  SELECT jsonb_build_object(
    'id', i.id, 'projectId', i.project_id, 'key', i.key, 'type', i.type,
    'summary', i.summary, 'description', i.description, 'status', i.status,
    'priority', i.priority, 'assigneeId', i.assignee_id, 'reporterId', i.reporter_id,
    'parentId', i.parent_id, 'sprintId', i.sprint_id, 'points', i.points,
    'labels', to_jsonb(i.labels), 'rank', i.rank,
    'createdAt', iso(i.created_at), 'updatedAt', iso(i.updated_at))
$$;
