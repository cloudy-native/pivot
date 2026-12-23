//! The history by session: what each agent did in one sitting, what the
//! person did in between, and how long things waited for them.
//! `changes.rs` has the entries one by one.

use crate::{
    Db, Result,
    backup::too_big,
    changes::{Filter, MATCH, RANGE, ROW},
    finish, json, p,
    repo::Ctx,
};
use serde_json::Value;

/// How much to read at once.
#[derive(Debug, Clone, Copy)]
pub struct Page<'a> {
    pub limit: i64,
    /// Most changes with each session, the latest ones.
    pub changes: usize,
    /// Texts longer than this are cut.
    pub clip: usize,
    /// Leave out what was done outside a session.
    pub only_sessions: bool,
    /// Count from this moment (ISO) instead of when the person last looked:
    /// a visit keeps the one it began with, however long it lasts.
    pub looked: Option<&'a str>,
}

/// Changes outside a session (the person's, an import's) belong together
/// until there is a gap this long.
const GAP: &str = "interval '30 minutes'";

/// Most waits in a reply.
const WAITS: usize = 200;

/// A page of sessions, newest first: `{items, next, waits, summary, since,
/// until, timeZone, lastLooked, recordedFrom}`.
///
/// An item is a session, or a run of changes outside one, with its changes
/// oldest first. A session that changed nothing and left no summary has
/// nothing to tell and is left out. `next` is the `before` of the next page.
/// `summary`, on the first page, counts what happened since the person last
/// looked, by the same rules as the filter `kind`.
pub async fn list(db: &Db, ctx: Ctx, f: &Filter<'_>, page: Page<'_>) -> Result<Value> {
    f.check()?;
    let mut page = Page {
        limit: page.limit.clamp(1, 200),
        ..page
    };
    let mut out = loop {
        match read(db, ctx, f, page).await {
            Err(e) if page.limit > 1 && too_big(&e) => page.limit /= 2,
            Err(e) if page.changes > 1 && too_big(&e) => page.changes /= 2,
            r => break r?,
        }
    };
    if f.before.is_none() && !page.only_sessions {
        out["summary"] = summary(db, ctx, page.looked).await?;
    }
    Ok(out)
}

async fn read(db: &Db, ctx: Ctx, f: &Filter<'_>, page: Page<'_>) -> Result<Value> {
    // moved, asked: the next change of status after being asked is the answer.
    // loose, run, own: changes outside a session, in runs with no long gap, each named after its first change.
    const RUN: &str = "PARTITION BY project_id, member_id, via, agent";
    let sql = format!(
        "WITH {RANGE},
           hit AS (
             SELECT c.id, c.at, c.project_id, c.member_id, c.via, c.agent,
               CASE WHEN c.session_id IN (SELECT id FROM sessions) THEN c.session_id END AS session
             FROM changes c, span
             WHERE {MATCH}),
           loose AS (
             SELECT *, CASE WHEN at - lag(at) OVER ({RUN} ORDER BY at, id) <= {GAP} THEN 0 ELSE 1 END AS starts
             FROM hit WHERE session IS NULL AND NOT CAST(:only AS boolean)),
           run AS (SELECT *, sum(starts) OVER ({RUN} ORDER BY at, id) AS nth FROM loose),
           own AS (SELECT *, first_value(id) OVER ({RUN}, nth ORDER BY at, id) AS item FROM run),
           did AS MATERIALIZED (
             SELECT session, count(*) AS n, max(at) AS last_at, mode() WITHIN GROUP (ORDER BY project_id) AS project_id
             FROM hit WHERE session IS NOT NULL GROUP BY session),
           item AS (
             SELECT s.id, 'session' AS type, COALESCE(s.project_id, d.project_id) AS project_id, s.member_id,
               s.agent, s.summary, s.cost_usd, s.started_at,
               GREATEST(s.started_at, s.ended_at, d.last_at) AS last_at, COALESCE(d.n, 0) AS n
             FROM sessions s CROSS JOIN span LEFT JOIN did d ON d.session = s.id
             WHERE d.n > 0 OR (s.summary <> '' AND CAST(:kind AS text) IS NULL AND CAST(:issue AS uuid) IS NULL
               AND (CAST(:by AS text) IS NULL OR made_by('agent', s.agent, CAST(:by AS text)))
               AND (CAST(:project AS uuid) IS NULL OR s.project_id = CAST(:project AS uuid))
               AND (span.since IS NULL OR COALESCE(s.ended_at, s.started_at) >= span.since)
               AND (span.upto IS NULL OR s.started_at < span.upto))
             UNION ALL
             SELECT item, CASE via WHEN 'app' THEN 'human' ELSE via END, project_id, member_id, agent, '',
               NULL, min(at), max(at), count(*)
             FROM own GROUP BY item, via, project_id, member_id, agent),
           page AS (
             SELECT * FROM item
             WHERE CAST(:before AS uuid) IS NULL
               OR (started_at, id) < (SELECT b.started_at, b.id FROM item b WHERE b.id = CAST(:before AS uuid))
             ORDER BY started_at DESC, id DESC LIMIT CAST(:limit AS integer) + 1),
           shown AS (SELECT * FROM page ORDER BY started_at DESC, id DESC LIMIT CAST(:limit AS integer)),
           entry AS MATERIALIZED (
             SELECT x.item, x.id, row_number() OVER (PARTITION BY x.item ORDER BY x.at DESC, x.id DESC) AS nth
             FROM (SELECT session AS item, id, at FROM hit WHERE session IS NOT NULL
               UNION ALL SELECT item, id, at FROM own) x
             WHERE x.item IN (SELECT id FROM shown)),
           told AS (
             SELECT e.item, jsonb_agg({ROW} ORDER BY c.at, c.id) AS changes
             FROM entry e JOIN changes c ON c.id = e.id
             WHERE e.nth <= CAST(:changes AS integer) GROUP BY e.item),
           moved AS (
             SELECT c.issue_id, c.at, c.label, c.title, c.project_id, c.fields,
               lead(c.at) OVER (PARTITION BY c.issue_id ORDER BY c.at, c.id) AS upto
             FROM changes c WHERE c.kind = 'task' AND (c.action = 'deleted' OR c.fields @> '[{{\"field\": \"status\"}}]')),
           asked AS (
             SELECT issue_id, at AS since, label, title, project_id, upto
             FROM moved WHERE fields @> '[{{\"field\": \"status\", \"to\": \"needs_you\"}}]'
             UNION ALL
             SELECT i.id, waiting_since(i), i.key, i.summary, i.project_id, NULL FROM issues i
             WHERE i.status = 'needs_you' AND NOT EXISTS (SELECT 1 FROM changes c
               WHERE c.issue_id = i.id AND c.kind = 'task' AND c.fields @> '[{{\"field\": \"status\", \"to\": \"needs_you\"}}]')),
           wait AS (
             SELECT a.*, i.id AS task, COALESCE(i.key, a.label) AS key, COALESCE(i.summary, a.title) AS name,
               COALESCE(i.project_id, a.project_id) AS project, i.needs_where
             FROM asked a CROSS JOIN span LEFT JOIN issues i ON i.id = a.issue_id
             WHERE (a.upto IS NOT NULL OR is_waiting(i))
               AND (CAST(:project AS uuid) IS NULL OR COALESCE(i.project_id, a.project_id) = CAST(:project AS uuid))
               AND (span.upto IS NULL OR a.since < span.upto)
               AND (a.upto IS NULL OR ((span.since IS NULL OR a.upto >= span.since)
                 AND ((SELECT count(*) FROM page) <= CAST(:limit AS integer) OR a.upto >= (SELECT min(started_at) FROM shown))))
             ORDER BY a.upto IS NOT NULL, a.since DESC LIMIT {WAITS})
         SELECT CAST(jsonb_build_object(
           'items', COALESCE((SELECT jsonb_agg(jsonb_build_object('id', s.id, 'type', s.type, 'projectId', s.project_id,
               'project', (SELECT key FROM projects p WHERE p.id = s.project_id), 'memberId', s.member_id,
               'agent', agent_name(s.agent), 'summary', left(s.summary, 2000),
               'state', COALESCE((SELECT session_state(x) FROM sessions x WHERE x.id = s.id), 'wrapped'),
               'costUsd', s.cost_usd, 'startedAt', iso(s.started_at), 'lastAt', iso(s.last_at), 'total', s.n, 'changes', COALESCE(t.changes, '[]'))
             ORDER BY s.started_at DESC, s.id DESC) FROM shown s LEFT JOIN told t ON t.item = s.id), '[]'),
           'next', CASE WHEN (SELECT count(*) FROM page) > CAST(:limit AS integer)
             THEN (SELECT id FROM shown ORDER BY started_at, id LIMIT 1) END,
           'waits', COALESCE((SELECT jsonb_agg(jsonb_build_object('key', w.key, 'title', w.name, 'issueId', w.issue_id,
               'projectId', w.project, 'where', CASE WHEN w.upto IS NULL THEN w.needs_where END,
               'since', iso(w.since), 'until', iso(w.upto)) ORDER BY w.upto IS NOT NULL, w.since DESC) FROM wait w), '[]'),
           'since', (SELECT iso(since) FROM span), 'until', (SELECT iso(upto) FROM span), 'timeZone', (SELECT tz FROM span),
           'lastLooked', (SELECT iso(looked) FROM span),
           'recordedFrom', (SELECT iso(min(at)) FROM changes)) AS text)"
    );
    let mut params = f.params(ctx);
    params.extend([
        ("before", f.before.map(|u| u.to_string())),
        ("limit", p(page.limit)),
        ("changes", p(page.changes)),
        ("clip", p(page.clip)),
        ("only", p(page.only_sessions)),
    ]);
    let mut tx = db.begin_as(ctx).await?;
    let r = tx.query(&sql, &params).await;
    json(finish(tx, r).await?)
}

/// Counts since the person last looked (or in the last 7 days, if they never
/// did). What waits for them counts however long ago they were asked.
async fn summary(db: &Db, ctx: Ctx, looked: Option<&str>) -> Result<Value> {
    let mut tx = db.begin_as(ctx).await?;
    let r = tx
        .query(
            "WITH t AS (SELECT date_trunc('milliseconds', COALESCE(
                 CASE WHEN CAST(:looked AS text) IS NOT NULL THEN history_time(:looked, m.time_zone, false) END,
                 last_looked(m), now() - interval '7 days')) AS since
               FROM members m WHERE id = CAST(:me AS uuid)),
               c AS (SELECT c AS c, c.issue_id, c.item_id, c.session_id FROM changes c, t WHERE c.at >= t.since)
             SELECT CAST(jsonb_build_object('since', (SELECT iso(since) FROM t),
               'changes', (SELECT count(*) FROM c),
               'finished', (SELECT count(DISTINCT issue_id) FROM c WHERE change_is(c, 'finished')),
               'builds', (SELECT count(DISTINCT item_id) FROM c WHERE change_is(c, 'builds')),
               'stopped', (SELECT count(DISTINCT session_id) FROM c WHERE change_is(c, 'stopped')),
               'waiting', (SELECT count(*) FROM issues i WHERE is_waiting(i))) AS text)",
            &[("me", p(ctx.me)), ("looked", looked.map(str::to_owned))],
        )
        .await;
    json(finish(tx, r).await?)
}

/// How many weeks of costs to tell.
const WEEKS: i64 = 8;

/// What sessions cost, by project and by the week they started in (from Monday,
/// in the member's time zone): `{weeks, costs}`. `usd` adds up what the `said`
/// ones of the `sessions` reported, and is null when none did. A session that
/// did nothing is left out, as in `list`.
pub async fn costs(db: &Db, ctx: Ctx) -> Result<Value> {
    let mut tx = db.begin_as(ctx).await?;
    let r = tx
        .query(
            "WITH z AS (SELECT time_zone AS tz, date_trunc('week', now() AT TIME ZONE time_zone) AS now
                 FROM members WHERE id = CAST(:me AS uuid)),
               w AS (SELECT CAST(z.now - n * interval '1 week' AS date) AS week, n
                 FROM z, generate_series(0, CAST(:weeks AS integer) - 1) n),
               c AS (SELECT s.project_id, CAST(date_trunc('week', s.started_at AT TIME ZONE z.tz) AS date) AS week,
                   sum(s.cost_usd) AS usd, count(s.cost_usd) AS said, count(*) AS sessions
                 FROM sessions s, z
                 WHERE s.started_at >= (z.now - (CAST(:weeks AS integer) - 1) * interval '1 week') AT TIME ZONE z.tz
                   AND (s.summary <> '' OR s.cost_usd IS NOT NULL
                     OR EXISTS (SELECT 1 FROM changes h WHERE h.workspace_id = s.workspace_id AND h.session_id = s.id))
                 GROUP BY 1, 2)
             SELECT CAST(jsonb_build_object('weeks', (SELECT jsonb_agg(week ORDER BY n) FROM w),
               'costs', COALESCE((SELECT jsonb_agg(jsonb_build_object('projectId', project_id, 'week', week,
                 'usd', usd, 'said', said, 'sessions', sessions) ORDER BY week DESC, project_id) FROM c), '[]')) AS text)",
            &[("me", p(ctx.me)), ("weeks", p(WEEKS))],
        )
        .await;
    json(finish(tx, r).await?)
}

/// The person has History open, or just left it.
pub async fn seen(db: &Db, ctx: Ctx) -> Result<()> {
    let mut tx = db.begin_as(ctx).await?;
    let r = tx
        .exec(
            "UPDATE members SET history_seen_at = last_looked(members), history_open_at = now()
             WHERE id = CAST(:me AS uuid)",
            &[("me", p(ctx.me))],
        )
        .await;
    finish(tx, r).await?;
    Ok(())
}
