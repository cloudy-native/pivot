-- The request role is pivot_app. A database from before it had that name keeps
-- its first role beside it, so the code that is running while this one deploys
-- (or comes back, if the deploy fails) still works. Both are confined by the
-- same policies. A new database has only pivot_app, and this changes nothing.
--
-- Same Data API rules as 0001: CAST(x AS t), no colon before a word.

DO $$
DECLARE
  g record;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'pivot_app') THEN
    CREATE ROLE pivot_app NOLOGIN;
  END IF;
  -- What the first role may do, table by table.
  FOR g IN
    SELECT t.table_name, t.privilege_type
    FROM information_schema.role_table_grants t JOIN pg_roles r ON r.rolname = t.grantee
    WHERE t.table_schema = 'public' AND NOT r.rolcanlogin AND NOT r.rolsuper AND r.rolname <> 'pivot_app'
      AND r.oid <> (SELECT relowner FROM pg_class WHERE oid = CAST('public.workspaces' AS regclass))
  LOOP
    EXECUTE format('GRANT %s ON public.%I TO pivot_app', g.privilege_type, g.table_name);
  END LOOP;
END
$$;
GRANT pivot_app TO CURRENT_USER;
GRANT USAGE ON SCHEMA public TO pivot_app;

-- Finished imports: the key and id of the Pivot project, under their new names.
UPDATE import_jobs SET report = jsonb_set(report, '{projects}', (
  SELECT jsonb_agg((
    SELECT jsonb_object_agg(regexp_replace(k, '^(?!jira|pivot)[a-z]+(Key|Id)$', 'pivot\1'), v)
    FROM jsonb_each(x) AS e(k, v)) ORDER BY n)
  FROM jsonb_array_elements(report->'projects') WITH ORDINALITY AS p(x, n)))
WHERE jsonb_typeof(report->'projects') = 'array' AND report->'projects' <> '[]';
