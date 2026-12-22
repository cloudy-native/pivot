-- Undoing a delete brings the whole task back. A deleted task's rows go to
-- issue_trash as JSON and stay there for 30 days: the task, its notes and work
-- log, links, blocks, Today rows, and the ids of what pointed at it.
--
-- Same Data API rules as 0001: CAST(x AS t), no colon before a word.

CREATE TABLE issue_trash (
  workspace_id uuid NOT NULL DEFAULT app_ws(),
  issue_id uuid NOT NULL,
  project_id uuid NOT NULL,
  data jsonb NOT NULL,
  deleted_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, issue_id),
  FOREIGN KEY (workspace_id, project_id) REFERENCES projects (workspace_id, id) ON DELETE CASCADE
);
GRANT SELECT, INSERT, UPDATE, DELETE ON issue_trash TO relay_app;
ALTER TABLE issue_trash ENABLE ROW LEVEL SECURITY;
CREATE POLICY ws ON issue_trash USING (workspace_id = app_ws()) WITH CHECK (workspace_id = app_ws());

-- Delete a task, keeping what restore_issue_trash needs. Also empties the
-- workspace's trash of anything older than 30 days.
CREATE FUNCTION trash_issue(target uuid) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  DELETE FROM issue_trash WHERE workspace_id = app_ws() AND deleted_at < now() - interval '30 days';
  INSERT INTO issue_trash (issue_id, project_id, data)
    SELECT i.id, i.project_id, jsonb_build_object(
      'issue', to_jsonb(i),
      'comments', (SELECT COALESCE(jsonb_agg(to_jsonb(c)), '[]') FROM comments c WHERE c.issue_id = i.id),
      'refs', (SELECT COALESCE(jsonb_agg(to_jsonb(r)), '[]') FROM issue_refs r WHERE r.issue_id = i.id),
      'links', (SELECT COALESCE(jsonb_agg(to_jsonb(l)), '[]') FROM issue_links l WHERE i.id IN (l.from_id, l.to_id)),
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

-- Insert rows saved as JSON. Columns added since they were saved keep their defaults.
CREATE FUNCTION insert_saved(tbl text, saved jsonb) RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  cols text;
BEGIN
  IF jsonb_array_length(saved) = 0 THEN
    RETURN;
  END IF;
  SELECT string_agg(quote_ident(a.attname), ', ' ORDER BY a.attnum) INTO cols
    FROM pg_attribute a
    WHERE a.attrelid = to_regclass(quote_ident(tbl)) AND a.attnum > 0 AND NOT a.attisdropped
      AND a.attgenerated = '' AND (saved->0) ? a.attname;
  EXECUTE format('INSERT INTO %1$I (%2$s) SELECT %2$s FROM jsonb_populate_recordset(CAST(NULL AS %1$I), $1)', tbl, cols)
    USING saved;
END
$$;

-- Put a deleted task back with everything trash_issue kept. False if it isn't
-- in the trash. Anything it pointed at that has gone since is left out.
CREATE FUNCTION restore_issue_trash(target uuid) RETURNS boolean LANGUAGE plpgsql AS $$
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

  UPDATE artifacts SET issue_id = target
    WHERE issue_id IS NULL AND id IN (SELECT CAST(x AS uuid) FROM jsonb_array_elements_text(d->'artifacts') x);
  UPDATE issues SET superseded_by = target
    WHERE superseded_by IS NULL AND id IN (SELECT CAST(x AS uuid) FROM jsonb_array_elements_text(d->'supersedes') x);
  UPDATE issues SET parent_id = target
    WHERE parent_id IS NULL AND id IN (SELECT CAST(x AS uuid) FROM jsonb_array_elements_text(d->'children') x);
  RETURN true;
END
$$;
