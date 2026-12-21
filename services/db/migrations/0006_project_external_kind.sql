-- Jira numbers projects and issues from the same base (10000 up), so a Jira
-- project's id can equal one of its epics' ids. Both become Pivot projects
-- (the Jira project by import, the epic by pivot_convert), and
-- projects_external then refused the second. Tell them apart by kind:
-- 'project' for a Jira project, 'issue' (or no kind) for a converted epic.
--
-- Same Data API rules as 0001: CAST(x AS t), no colon before a word.

UPDATE projects SET external = external || jsonb_build_object('kind', 'project')
  WHERE external IS NOT NULL AND external->>'source' = 'jira'
    AND NOT (external ? 'kind') AND NOT (external ? 'url');

DROP INDEX projects_external;
CREATE UNIQUE INDEX projects_external ON projects (workspace_id, (external->>'site'),
  (COALESCE(external->>'kind', 'issue')), (external->>'id'))
  WHERE external IS NOT NULL;
