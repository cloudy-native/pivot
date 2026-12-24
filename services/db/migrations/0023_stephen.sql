-- The product is called Stephen now. The same function as in 0020_limits, with the new name in its message.
CREATE OR REPLACE FUNCTION enforce_quota() RETURNS trigger LANGUAGE plpgsql AS $$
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
    RAISE EXCEPTION 'Free Stephen allows % %. Remove some, or move to your own Stephen stack.', most, what
      USING ERRCODE = '53400';
  END IF;
  RETURN NEW;
END
$$;
