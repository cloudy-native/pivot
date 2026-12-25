//! Builds a task waits for (0026_builds.sql). GitHub's answers come in through
//! `github::save`, which calls `settle`.
use super::*;

/// A task with one of these unfinished is blocked. For a query that has the task as `i`.
pub(crate) const UNBUILT: &str =
    "EXISTS (SELECT 1 FROM builds b WHERE b.issue_id = i.id AND b.state <> 'passed')";
const MAX_BUILDS: i64 = 20;

/// What to wait for. `kind` is `commit`, `ref` (a branch or tag) or `run`,
/// and `target` says which one.
pub struct NewBuild {
    /// `owner/repo`; None for the only GitHub repository among the project's places.
    pub repo: Option<String>,
    /// The workflow's file; empty for a run.
    pub workflow: String,
    pub kind: &'static str,
    pub target: String,
}

/// Make a task wait for a build. One it waits for already is returned as it
/// is, but for a branch or tag that has passed: that waits for the next run.
pub async fn add_build(db: &Db, ctx: Ctx, issue: Uuid, new: &NewBuild) -> Result<Value> {
    in_ws!(db, ctx, |tx| async {
        let about: Value = json(
            tx.query(
                "SELECT CAST(jsonb_build_object(
                   'github', EXISTS (SELECT 1 FROM github_connections),
                   'builds', (SELECT count(*) FROM builds b WHERE b.issue_id = i.id),
                   'places', (SELECT COALESCE(jsonb_agg(x.location), '[]') FROM places x
                     WHERE x.project_id = i.project_id AND x.kind = 'git')) AS text)
                 FROM issues i WHERE i.id = CAST(:id AS uuid)",
                &[("id", p(issue))],
            )
            .await?,
        )?;
        if about["github"] != true {
            return Err(bad(
                "Connect GitHub first, in Settings: Stephen can't see builds without it",
            ));
        }
        if about["builds"].as_i64().unwrap_or(0) >= MAX_BUILDS {
            return Err(bad(format!("a task can wait for {MAX_BUILDS} builds")));
        }
        let repo = match &new.repo {
            Some(r) => r.to_ascii_lowercase(),
            None => only_repo(&about["places"])?,
        };
        let params = [
            ("issue", p(issue)),
            ("repo", p(repo)),
            ("workflow", p(&new.workflow)),
            ("kind", p(new.kind)),
            ("target", p(&new.target)),
        ];
        let same = "issue_id = CAST(:issue AS uuid) AND repo = :repo AND workflow = :workflow AND kind = :kind AND target = :target";
        tx.exec(
            &format!("DELETE FROM builds WHERE {same} AND kind = 'ref' AND state = 'passed'"),
            &params,
        )
        .await?;
        tx.exec(
            "INSERT INTO builds (issue_id, repo, workflow, kind, target)
             VALUES (CAST(:issue AS uuid), :repo, :workflow, :kind, :target) ON CONFLICT DO NOTHING",
            &params,
        )
        .await?;
        json(
            tx.query(
                &format!("SELECT CAST(build_json(b) AS text) FROM builds b WHERE {same}"),
                &params,
            )
            .await?,
        )
    })
}

fn only_repo(places: &Value) -> Result<String> {
    let mut repos: Vec<String> = places
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|l| {
            let at = normalize_remote(l.as_str()?);
            let name = at.strip_prefix("github.com/")?;
            (name.split('/').count() == 2).then(|| name.to_owned())
        })
        .collect();
    repos.sort();
    repos.dedup();
    match repos.as_slice() {
        [one] => Ok(one.clone()),
        [] => Err(bad(
            "say which repository, as owner/repo: the project has none on GitHub among its places",
        )),
        many => Err(bad(format!("say which repository: {}", many.join(" or ")))),
    }
}

/// One build of a task, by id.
pub async fn build(db: &Db, ctx: Ctx, issue: Uuid, id: Uuid) -> Result<Value> {
    in_ws!(db, ctx, |tx| async {
        json(
            tx.query(
                "SELECT CAST(build_json(b) AS text) FROM builds b
                 WHERE id = CAST(:id AS uuid) AND issue_id = CAST(:issue AS uuid)",
                &[("id", p(id)), ("issue", p(issue))],
            )
            .await?,
        )
    })
}

/// Stop waiting for a build. A task that is in Needs you because it failed goes back.
pub async fn remove_build(db: &Db, ctx: Ctx, issue: Uuid, id: Uuid) -> Result<()> {
    in_ws!(db, ctx, |tx| async {
        let which = [("id", p(id)), ("issue", p(issue))];
        let one = "b.id = CAST(:id AS uuid) AND b.issue_id = CAST(:issue AS uuid)";
        take_back(tx, one, &which).await?;
        let n = tx
            .exec(&format!("DELETE FROM builds b WHERE {one}"), &which)
            .await?;
        if n == 0 { Err(Error::NotFound) } else { Ok(()) }
    })
}

/// `remove_build`, by what it waits for.
pub async fn forget_build(db: &Db, ctx: Ctx, issue: Uuid, new: &NewBuild) -> Result<()> {
    let detail = issue_detail(db, ctx, issue).await?;
    let same = |b: &&Value| {
        new.repo
            .as_ref()
            .is_none_or(|r| b["repository"] == json!(r))
            && b["workflow"] == json!(new.workflow)
            && b["kind"] == json!(new.kind)
            && b["target"] == json!(new.target)
    };
    let found = detail["builds"].as_array().into_iter().flatten().find(same);
    match found.and_then(|b| b["id"].as_str()?.parse().ok()) {
        Some(id) => remove_build(db, ctx, issue, id).await,
        None => Err(bad("the task doesn't wait for that build")),
    }
}

/// Return tasks from Needs you to where they were, if they are still there for
/// one of `which` builds and not for something said since.
async fn take_back(
    tx: &mut dyn Tx,
    which: &str,
    params: &[(&'static str, Option<String>)],
) -> Result<u64> {
    tx.exec(
        &format!(
            "WITH d AS (SELECT b.id, b.issue_id, b.step, b.back FROM builds b WHERE b.back IS NOT NULL AND {which}),
               m AS (UPDATE issues i SET status = d.back, updated_at = now() FROM d
                 WHERE i.id = d.issue_id AND i.status = 'needs_you' AND i.needs_step = d.step)
             UPDATE builds SET step = NULL, back = NULL WHERE id IN (SELECT id FROM d)"
        ),
        params,
    )
    .await
}

/// The builds to ask GitHub about, for `github::plan`: those that haven't
/// passed, on open tasks of live projects, the longest waiting first.
pub(crate) fn awaited() -> String {
    format!(
        "COALESCE((SELECT jsonb_agg(jsonb_build_object('id', b.id, 'repo', b.repo, 'workflow', b.workflow,
             'kind', b.kind, 'target', b.target, 'name', build_name(b.workflow, b.kind, b.target), 'state', b.state,
             'run', b.run_id, 'attempt', b.attempt, 'job', b.job, 'since', iso(b.created_at)) ORDER BY b.created_at)
           FROM builds b JOIN issues i ON i.id = b.issue_id JOIN projects p ON p.id = i.project_id
           WHERE b.state <> 'passed' AND i.status NOT IN ('done', 'dropped') AND p.stage NOT IN {SHELVED}), '[]')"
    )
}

/// What GitHub said of builds: `{id, state, run, attempt, job, step, artifacts}`.
/// `step` is what to ask of the human if it failed, `artifacts` (`{id, name,
/// expiresAt}`) what it made if it passed. A failure moves a task in Ready or
/// Doing to Needs you, once for each attempt, and the next attempt moves it back.
pub(crate) async fn settle(tx: &mut dyn Tx, found: &[Value]) -> Result<u64> {
    if found.is_empty() {
        return Ok(0);
    }
    let builds = [("builds", p(json!(found)))];
    let x = "jsonb_to_recordset(CAST(:builds AS jsonb)) AS x(id uuid, state text, run bigint, attempt integer,
        job text, step text, artifacts jsonb)";
    let mut n = tx
        .exec(
            &format!(
                "UPDATE builds b SET state = x.state, run_id = COALESCE(x.run, b.run_id),
                   attempt = COALESCE(x.attempt, b.attempt), job = COALESCE(x.job, '') FROM {x}
                 WHERE b.id = x.id AND b.state <> 'passed' AND (b.state, b.run_id, b.attempt) IS DISTINCT FROM
                   (x.state, COALESCE(x.run, b.run_id), COALESCE(x.attempt, b.attempt))"
            ),
            &builds,
        )
        .await?;
    // Before the next failure, so that a task goes back to where it was at first.
    n += take_back(
        tx,
        "(b.state IN ('running', 'passed') OR (b.state = 'failed' AND b.told <> b.run_id || '/' || b.attempt))",
        &[],
    )
    .await?;
    n += tx
        .exec(
            &format!(
                "WITH h AS (SELECT DISTINCT ON (b.issue_id) b.id, b.issue_id, i.status, x.step
                   FROM builds b JOIN issues i ON i.id = b.issue_id JOIN {x} ON x.id = b.id
                   WHERE b.state = 'failed' AND x.step IS NOT NULL AND i.status IN ('ready', 'doing')
                     AND b.told <> b.run_id || '/' || b.attempt
                   ORDER BY b.issue_id, b.created_at),
                 m AS (UPDATE issues i SET status = 'needs_you', needs_where = 'GitHub', needs_step = h.step,
                   needs_choices = '[]', updated_at = now() FROM h WHERE i.id = h.issue_id)
                 UPDATE builds b SET told = b.run_id || '/' || b.attempt, step = h.step, back = h.status
                 FROM h WHERE b.id = h.id"
            ),
            &builds,
        )
        .await?;
    n += tx
        .exec(
            &format!(
                "INSERT INTO artifacts (project_id, issue_id, name, kind, location, status, expires_at)
                 SELECT i.project_id, i.id, left(a->>'name', 300), 'build', l.at, 'final', CAST(a->>'expiresAt' AS timestamptz)
                 FROM {x} JOIN builds b ON b.id = x.id JOIN issues i ON i.id = b.issue_id
                   CROSS JOIN LATERAL jsonb_array_elements(x.artifacts) a
                   CROSS JOIN LATERAL (SELECT 'https://github.com/' || b.repo || '/actions/runs/' || b.run_id
                     || '/artifacts/' || (a->>'id') AS at) l
                 WHERE b.state = 'passed'
                   AND NOT EXISTS (SELECT 1 FROM artifacts o WHERE o.issue_id = i.id AND o.location = l.at)"
            ),
            &builds,
        )
        .await?;
    Ok(n)
}

/// A renamed repository: `old` in lower case, `new` as GitHub writes it.
pub(crate) async fn rename_builds(tx: &mut dyn Tx, old: &str, new: &str) -> Result<u64> {
    let names = [("old", p(old)), ("new", p(new))];
    tx.exec(
        "DELETE FROM builds b USING builds o WHERE b.repo = :old AND o.repo = lower(:new) AND o.issue_id = b.issue_id
           AND (o.workflow, o.kind, o.target) = (b.workflow, b.kind, b.target)",
        &names,
    )
    .await?;
    tx.exec(
        "UPDATE builds SET repo = lower(:new) WHERE repo = :old",
        &names,
    )
    .await
}
