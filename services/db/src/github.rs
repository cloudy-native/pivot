//! The workspace's GitHub connection and its copy of how pull requests stand
//! (0018_github.sql). What GitHub says is read elsewhere (services/github);
//! this decides what it means for tasks.

use crate::{
    Db, Result, Tx, changes, finish, json, p,
    pivot::{self, SHELVED},
    repo::Ctx,
};
use serde_json::{Value, json};
use uuid::Uuid;

/// A new connection, replacing any the workspace has.
pub struct Connection<'a> {
    pub app: u64,
    pub slug: &'a str,
    pub owner: &'a str,
    pub login: &'a str,
    /// Sealed; the database never sees the keys.
    pub secret: &'a str,
    pub hook: Uuid,
}

pub async fn connect(db: &Db, ctx: Ctx, c: &Connection<'_>) -> Result<()> {
    let mut tx = db.begin_as(ctx).await?;
    let r = tx
        .exec(
            "INSERT INTO github_connections (app_id, slug, owner, login, secret, hook, created_by)
             VALUES (CAST(:app AS bigint), :slug, :owner, :login, :secret, CAST(:hook AS uuid), CAST(:me AS uuid))
             ON CONFLICT (workspace_id) DO UPDATE SET app_id = EXCLUDED.app_id, slug = EXCLUDED.slug,
               owner = EXCLUDED.owner, login = EXCLUDED.login, secret = EXCLUDED.secret, hook = EXCLUDED.hook,
               installed = false, lacks = '[]', read_at = NULL, alerts_at = NULL, renamed = '{}', error = NULL, created_by = EXCLUDED.created_by, created_at = now()",
            &[
                ("app", p(c.app)),
                ("slug", p(c.slug)),
                ("owner", p(c.owner)),
                ("login", p(c.login)),
                ("secret", p(c.secret)),
                ("hook", p(c.hook)),
                ("me", p(ctx.me)),
            ],
        )
        .await;
    finish(tx, r).await?;
    Ok(())
}

/// What Settings shows, or null. Never the keys.
pub async fn connection(db: &Db, ctx: Ctx) -> Result<Value> {
    let mut tx = db.begin_as(ctx).await?;
    let r = tx
        .query(
            &format!(
                "SELECT CAST(COALESCE((SELECT jsonb_build_object('slug', c.slug, 'owner', c.owner, 'login', c.login,
                   'hook', c.hook, 'installed', c.installed, 'lacks', c.lacks, 'error', c.error, 'readAt', iso(c.read_at),
                   'connectedAt', iso(c.created_at),
                   'repos', (SELECT count(DISTINCT lower(x.location)) FROM places x JOIN projects p ON p.id = x.project_id
                     WHERE x.kind = 'git' AND lower(x.location) LIKE '%github.com%' AND p.stage NOT IN {SHELVED}))
                 FROM github_connections c), 'null') AS text)"
            ),
            &[],
        )
        .await;
    json(finish(tx, r).await?)
}

/// Forget the connection and what GitHub said. Links and builds stay on their tasks.
pub async fn disconnect(db: &Db, ctx: Ctx) -> Result<()> {
    let mut tx = db.begin_as(ctx).await?;
    let r = async {
        tx.exec("DELETE FROM github_prs", &[]).await?;
        tx.exec(
            "UPDATE builds SET state = 'unseen' WHERE state <> 'passed'",
            &[],
        )
        .await?;
        tx.exec("DELETE FROM github_connections", &[]).await
    }
    .await;
    finish(tx, r).await?;
    Ok(())
}

/// What to read, or null without a connection:
/// `{app, login, secret, hook, repos: [{location, key}], follow: [ref], builds, milestones, alerts}`.
/// `follow` are single pull requests to look at even if they aren't among a
/// repository's latest: linked ones not known yet, and those still open.
/// `builds` are those that tasks wait for (`pivot::awaited`), `milestones` those without a release (`pivot::unreleased`),
/// `alerts` are `{due, open}` (`pivot::watched`).
pub async fn plan(db: &Db, ws: Uuid) -> Result<Value> {
    let mut tx = db.begin_github(ws).await?;
    let r = tx
        .query(
            &format!(
                "SELECT CAST(COALESCE((SELECT jsonb_build_object('app', c.app_id, 'login', c.login,
                   'secret', c.secret, 'hook', c.hook,
                   'repos', COALESCE((SELECT jsonb_agg(jsonb_build_object('location', x.location, 'key', p.key)
                       ORDER BY p.active_at DESC)
                     FROM places x JOIN projects p ON p.id = x.project_id
                     WHERE x.kind = 'git' AND lower(x.location) LIKE '%github.com%' AND p.stage NOT IN {SHELVED}), '[]'),
                   'follow', COALESCE((SELECT jsonb_agg(f.ref ORDER BY f.known, f.ref) FROM (
                     SELECT DISTINCT l.ref, g.ref IS NOT NULL AS known
                     FROM (SELECT pr_ref(r.url) AS ref FROM issue_refs r JOIN issues i ON i.id = r.issue_id
                         JOIN projects p ON p.id = i.project_id WHERE p.stage NOT IN {SHELVED}
                       UNION SELECT ref FROM github_prs) l
                       LEFT JOIN github_prs g ON g.ref = l.ref
                     WHERE l.ref IS NOT NULL AND (g.ref IS NULL OR g.state IN ('open', 'draft')
                       OR (g.state = 'unseen' AND g.read_at < now() - interval '1 day'))) f), '[]'),
                   'builds', {}, 'milestones', {}, 'alerts', {})
                 FROM github_connections c), 'null') AS text)",
                pivot::awaited(),
                pivot::unreleased(),
                pivot::watched()
            ),
            &[],
        )
        .await;
    json(finish(tx, r).await?)
}

/// What a read found. `prs` are `{ref, url, title, state, checks, threads, waits,
/// mergedAt, keys}`: `checks` and `threads` are null where they couldn't be read, `keys` are
/// the tasks it names. `repos` are the ones read, as `owner/repo`. `moved` are
/// repositories with a new name: the old one in lower case, and the new one.
#[derive(Default)]
pub struct Found {
    pub installed: bool,
    /// Permissions the app was made without.
    pub lacks: Vec<&'static str>,
    pub error: Option<String>,
    pub prs: Vec<Value>,
    /// See `pivot::settle`.
    pub builds: Vec<Value>,
    /// See `pivot::released`.
    pub releases: Vec<Value>,
    /// See `pivot::alerted`. None if they weren't read.
    pub alerts: Option<Vec<Value>>,
    pub repos: Vec<String>,
    pub moved: Vec<(String, String)>,
}

/// Give what is known of a renamed repository its new name: links on tasks,
/// and the copy of its pull requests. Before anything new is saved, or its
/// pull requests would link themselves again and move their tasks again.
/// Places keep the name they have: it is how an agent in an older clone finds
/// the project.
async fn rename(tx: &mut dyn Tx, old: &str, new: &str) -> Result<u64> {
    let names = [("old", p(old)), ("new", p(new))];
    let mut n = 0;
    // `at`: the old address, as far as the repository. The rest stays as it is.
    let mine = "JOIN (VALUES ('https://github.com/' || :old), ('http://github.com/' || :old)) a(at)
        ON lower(left(r.url, length(a.at))) = a.at AND substr(r.url, length(a.at) + 1, 1) IN ('', '/', '?', '#')";
    let to = "'https://github.com/' || :new || substr(r.url, length(a.at) + 1)";
    // One entry for each project, not one for each link.
    n += tx
        .exec(
            &format!(
                "WITH hit AS (SELECT r.id, r.issue_id, r.kind, {to} AS url FROM issue_refs r {mine}),
                   fresh AS (SELECT DISTINCT ON (h.issue_id, h.kind, h.url) h.* FROM hit h
                     WHERE length(h.url) <= 2000 AND NOT EXISTS (SELECT 1 FROM issue_refs o
                       WHERE o.issue_id = h.issue_id AND o.kind = h.kind AND o.url = h.url)
                     ORDER BY h.issue_id, h.kind, h.url, h.id),
                   done AS (UPDATE issue_refs r SET url = f.url FROM fresh f WHERE r.id = f.id RETURNING r.issue_id)
                 INSERT INTO changes (via, kind, action, project_id, title, fields)
                 SELECT 'github', 'link', 'changed', i.project_id,
                   'Renamed on GitHub, ' || count(*) || CASE count(*) WHEN 1 THEN ' link' ELSE ' links' END,
                   jsonb_build_array(jsonb_build_object('field', 'url',
                     'from', 'https://github.com/' || :old, 'to', 'https://github.com/' || :new))
                 FROM done d JOIN issues i ON i.id = d.issue_id GROUP BY i.project_id"
            ),
            &names,
        )
        .await?;
    // The rest are on their task under the new name too.
    n += tx
        .exec(
            &format!(
                "DELETE FROM issue_refs d USING (SELECT r.id, r.issue_id, r.kind, {to} AS url FROM issue_refs r {mine}) h
                 WHERE d.id = h.id AND EXISTS (SELECT 1 FROM issue_refs o
                   WHERE o.issue_id = h.issue_id AND o.kind = h.kind AND o.url = h.url)"
            ),
            &names,
        )
        .await?;
    // What a read under the new name already knew stays; that a merge has
    // moved its tasks counts from either.
    let same = "g.ref = lower(:new) || substr(o.ref, length(:old) + 1) AND split_part(o.ref, '/pull/', 1) = :old";
    tx.exec(
        &format!("UPDATE github_prs g SET applied = true FROM github_prs o WHERE {same} AND o.applied AND NOT g.applied"),
        &names,
    )
    .await?;
    n += tx
        .exec(
            &format!("DELETE FROM github_prs o USING github_prs g WHERE {same}"),
            &names,
        )
        .await?;
    n += tx
        .exec(
            "UPDATE github_prs SET ref = lower(:new) || substr(ref, length(:old) + 1),
               url = 'https://github.com/' || :new || substr(ref, length(:old) + 1)
             WHERE split_part(ref, '/pull/', 1) = :old",
            &names,
        )
        .await?;
    n += pivot::rename_builds(tx, old, new).await?;
    n += pivot::rename_alerts(tx, old, new).await?;
    // Links it has made, so that one that was removed isn't made again.
    tx.exec(
        "INSERT INTO github_links (issue_id, ref) SELECT issue_id, lower(:new) || substr(ref, length(:old) + 1)
         FROM github_links WHERE split_part(ref, '/pull/', 1) = :old ON CONFLICT DO NOTHING",
        &names,
    )
    .await?;
    tx.exec(
        "DELETE FROM github_links WHERE split_part(ref, '/pull/', 1) = :old",
        &names[..1],
    )
    .await?;
    Ok(n)
}

/// Save what GitHub said: link pull requests to the tasks they name, and move
/// a task to Verify when its last open one has merged. True if anything
/// changed that a person could see.
///
/// The first read after connecting fills in the past, and its links leave no
/// history. A merge from before the connection moves only a task in Doing, and
/// not one that was put there after the merge. One from before the task moves
/// nothing.
pub async fn save(db: &Db, ws: Uuid, f: &Found) -> Result<bool> {
    let mut tx = db.begin_github(ws).await?;
    let r = async {
        let first: Value = json(
            tx.query(
                "SELECT CAST(COALESCE((SELECT to_jsonb(read_at IS NULL) FROM github_connections FOR UPDATE), 'null') AS text)",
                &[],
            )
            .await?,
        )?;
        // Disconnected while GitHub was being read.
        if first.is_null() {
            return Ok(false);
        }
        if first == true {
            changes::pause(&mut *tx).await?;
        }
        let prs = [("prs", p(json!(f.prs)))];
        let mut n = 0;
        for (old, new) in &f.moved {
            n += rename(&mut *tx, old, new).await?;
        }
        if !f.prs.is_empty() {
            n += tx
                .exec(
                    "INSERT INTO github_prs AS g (ref, url, title, state, checks, threads, waits, merged_at)
                     SELECT x.ref, x.url, x.title, x.state, COALESCE(x.checks, o.checks, 'none'),
                       COALESCE(x.threads, o.threads, 0),
                       x.waits OR (x.threads IS NULL AND COALESCE(o.waits AND o.threads > 0, false)), x.\"mergedAt\"
                     FROM jsonb_to_recordset(CAST(:prs AS jsonb)) AS x(ref text, url text, title text, state text,
                       checks text, threads integer, waits boolean, \"mergedAt\" timestamptz)
                       LEFT JOIN github_prs o ON o.ref = x.ref
                     ORDER BY x.ref
                     ON CONFLICT (workspace_id, ref) DO UPDATE SET url = EXCLUDED.url, title = EXCLUDED.title,
                       state = EXCLUDED.state, checks = EXCLUDED.checks, threads = EXCLUDED.threads, waits = EXCLUDED.waits,
                       merged_at = EXCLUDED.merged_at, read_at = now()
                     WHERE (g.title, g.state, g.checks, g.threads, g.waits) IS DISTINCT FROM
                       (EXCLUDED.title, EXCLUDED.state, EXCLUDED.checks, EXCLUDED.threads, EXCLUDED.waits) OR g.state = 'unseen'",
                    &prs,
                )
                .await?;
            n += tx
                .exec(
                    "WITH named AS (
                       SELECT DISTINCT i.id AS issue_id, x.ref, x.url
                       FROM jsonb_to_recordset(CAST(:prs AS jsonb)) AS x(ref text, url text, keys jsonb),
                         jsonb_array_elements_text(x.keys) k JOIN issues i ON i.key = k),
                     fresh AS (INSERT INTO github_links (issue_id, ref) SELECT issue_id, ref FROM named
                       ON CONFLICT DO NOTHING RETURNING issue_id, ref)
                     INSERT INTO issue_refs (issue_id, kind, url)
                     SELECT n.issue_id, 'pr', n.url FROM fresh JOIN named n USING (issue_id, ref)
                     WHERE NOT EXISTS (SELECT 1 FROM issue_refs r WHERE r.issue_id = n.issue_id AND pr_ref(r.url) = n.ref)
                     ON CONFLICT DO NOTHING",
                    &prs,
                )
                .await?;
        }
        if first == true {
            changes::resume(&mut *tx).await?;
        }
        n += tx
            .exec(
                "UPDATE issues i SET status = 'verify', updated_at = now()
                 WHERE i.status IN ('ready', 'doing')
                   AND EXISTS (SELECT 1 FROM issue_refs r JOIN github_prs g ON g.ref = pr_ref(r.url), github_connections c
                     WHERE r.issue_id = i.id AND g.state = 'merged' AND NOT g.applied
                       AND g.merged_at > i.created_at
                       AND (g.merged_at > c.created_at OR (i.status = 'doing' AND NOT EXISTS (SELECT 1 FROM changes h
                         WHERE h.issue_id = i.id AND h.kind = 'task' AND h.at > g.merged_at
                           AND h.fields @> '[{\"field\": \"status\", \"to\": \"doing\"}]'))))
                   AND NOT EXISTS (SELECT 1 FROM issue_refs r JOIN github_prs g ON g.ref = pr_ref(r.url)
                     WHERE r.issue_id = i.id AND g.state IN ('open', 'draft'))",
                &[],
            )
            .await?;
        n += pivot::settle(&mut *tx, &f.builds).await?;
        n += pivot::released(&mut *tx, &f.releases).await?;
        if let Some(alerts) = &f.alerts {
            n += pivot::alerted(&mut *tx, alerts).await?;
            tx.exec("UPDATE github_connections SET alerts_at = now()", &[]).await?;
        }
        // Not before it is on a task: agents often link one after merging it.
        tx.exec(
            "UPDATE github_prs g SET applied = true
             WHERE g.state = 'merged' AND NOT g.applied AND EXISTS (SELECT 1 FROM issue_refs r WHERE pr_ref(r.url) = g.ref)",
            &[],
        )
        .await?;
        // Keep what is on a task, and what waits for the human in a repository of theirs.
        if f.error.is_none() && f.installed {
            n += tx
                .exec(
                    "DELETE FROM github_prs g
                     WHERE NOT EXISTS (SELECT 1 FROM issue_refs r WHERE pr_ref(r.url) = g.ref)
                       AND NOT (g.waits AND split_part(g.ref, '/pull/', 1) IN
                         (SELECT jsonb_array_elements_text(CAST(:repos AS jsonb))))",
                    &[("repos", p(json!(f.repos)))],
                )
                .await?;
        }
        let state = [("installed", p(f.installed)), ("error", f.error.clone())];
        n += tx
            .exec(
                "UPDATE github_connections SET installed = CAST(:installed AS boolean), error = :error
                 WHERE installed <> CAST(:installed AS boolean) OR error IS DISTINCT FROM CAST(:error AS text)",
                &state,
            )
            .await?;
        if f.error.is_none() && f.installed {
            n += tx
                .exec(
                    "UPDATE github_connections SET lacks = CAST(:lacks AS jsonb) WHERE lacks <> CAST(:lacks AS jsonb)",
                    &[("lacks", p(json!(f.lacks)))],
                )
                .await?;
            let renamed: serde_json::Map<String, Value> = f
                .moved
                .iter()
                .map(|(old, new)| (old.clone(), json!(new.to_ascii_lowercase())))
                .collect();
            n += tx
                .exec(
                    "UPDATE github_connections SET renamed = CAST(:renamed AS jsonb) WHERE renamed <> CAST(:renamed AS jsonb)",
                    &[("renamed", p(json!(renamed)))],
                )
                .await?;
            tx.exec("UPDATE github_connections SET read_at = now()", &[]).await?;
        }
        Ok(n > 0)
    }
    .await;
    finish(tx, r).await
}
