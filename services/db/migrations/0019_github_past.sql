-- A merge from before GitHub was connected now moves its task too
-- (services/db/src/github.rs). Workspaces connected already have those marked
-- as dealt with: clear the marks, so that the next read looks at each once more.
--
-- Same Data API rules as 0001: CAST(x AS t), no colon before a word.

UPDATE github_prs g SET applied = false
FROM github_connections c
WHERE c.workspace_id = g.workspace_id AND g.state = 'merged' AND g.merged_at <= c.created_at;
