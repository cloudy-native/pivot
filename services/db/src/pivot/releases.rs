//! Releases on GitHub that milestones were heading for (0027_releases.sql).
use super::*;

/// The milestones a release could close, for `github::plan`: open ones of live
/// projects with a repository on GitHub, that had no release yet. `since`: an
/// earlier release isn't theirs.
pub(crate) fn unreleased() -> String {
    format!(
        "COALESCE((SELECT jsonb_agg(jsonb_build_object('id', m.id, 'name', m.name,
             'since', iso(GREATEST(m.created_at, c.created_at)), 'places', x.at))
           FROM milestones m JOIN projects p ON p.id = m.project_id
             CROSS JOIN LATERAL (SELECT jsonb_agg(x.location) AS at FROM places x
               WHERE x.project_id = p.id AND x.kind = 'git' AND lower(x.location) LIKE '%github.com%') x
           WHERE m.state = 'open' AND m.release_url IS NULL AND x.at IS NOT NULL AND p.stage NOT IN {SHELVED}), '[]')"
    )
}

/// Note the release of each milestone (`{id, tag, url}`), file it there, and
/// close the milestone if nothing is open in it. With open tasks it stays
/// open: where they go is for the human to say, and the standup asks.
pub(crate) async fn released(tx: &mut dyn Tx, found: &[Value]) -> Result<u64> {
    if found.is_empty() {
        return Ok(0);
    }
    tx.exec(
        "WITH hit AS (UPDATE milestones m SET release_tag = x.tag, release_url = x.url,
             state = CASE WHEN EXISTS (SELECT 1 FROM issues i WHERE i.milestone_id = m.id
               AND i.status NOT IN ('done', 'dropped')) THEN 'open' ELSE 'done' END
           FROM jsonb_to_recordset(CAST(:found AS jsonb)) AS x(id uuid, tag text, url text)
           WHERE m.id = x.id AND m.state = 'open' AND m.release_url IS NULL
           RETURNING m.id, m.project_id, x.tag, x.url),
         known AS (UPDATE artifacts a SET milestone_id = h.id FROM hit h
           WHERE a.project_id = h.project_id AND a.location = h.url AND a.milestone_id IS NULL),
         filed AS (INSERT INTO artifacts (project_id, milestone_id, name, kind, location, status)
           SELECT h.project_id, h.id, h.tag, 'release', h.url, 'published' FROM hit h
           WHERE NOT EXISTS (SELECT 1 FROM artifacts a WHERE a.project_id = h.project_id AND a.location = h.url))
         UPDATE projects p SET active_at = now() FROM hit h WHERE p.id = h.project_id",
        &[("found", p(json!(found)))],
    )
    .await
}
