-- A milestone says what done looks like, and remembers when it was reached.
--
-- Same Data API rules as 0001: CAST(x AS t), no colon before a word.

ALTER TABLE milestones ADD COLUMN description text NOT NULL DEFAULT '' CHECK (length(description) <= 2000);
-- When it left Open. Empty for those closed before this migration: nobody wrote it down.
ALTER TABLE milestones ADD COLUMN closed_at timestamptz;

CREATE FUNCTION milestone_closed() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.state = 'open' THEN
    NEW.closed_at := NULL;
  ELSIF OLD.state = 'open' THEN
    NEW.closed_at := now();
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER milestone_closed BEFORE UPDATE OF state ON milestones FOR EACH ROW EXECUTE FUNCTION milestone_closed();

CREATE OR REPLACE FUNCTION milestone_json(m milestones) RETURNS jsonb LANGUAGE sql STABLE AS $$
  SELECT jsonb_build_object('id', m.id, 'projectId', m.project_id, 'name', m.name, 'description', m.description,
    'due', m.due, 'state', m.state, 'closedAt', iso(m.closed_at))
$$;

DROP TRIGGER record_change ON milestones;
CREATE TRIGGER record_change AFTER INSERT OR UPDATE OR DELETE ON milestones FOR EACH ROW EXECUTE FUNCTION record_change(
  'milestone', 'project_id=project', 'name=name', 'description=description', 'due=due', 'state=state');
