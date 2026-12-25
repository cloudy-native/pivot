//! Security alerts on GitHub that become tasks (0028_alerts.sql): one for each
//! package, rule or secret, however many alerts it has.
use super::*;

/// New tasks from one read, the worst first. The rest come with later reads.
const MAX_NEW: usize = 20;
/// Alerts linked to a task from one read. One rule can have hundreds.
const MAX_LINKS: usize = 20;
/// The check that GitHub gives the evidence for.
const CHECK: &str = "GitHub shows the linked alerts as fixed";

/// For `github::plan`: whether alerts are due to be read, and the open ones known.
pub(crate) fn watched() -> &'static str {
    "jsonb_build_object('due', COALESCE(c.alerts_at < now() - interval '1 day', true),
       'open', COALESCE((SELECT jsonb_agg(jsonb_build_object('repo', a.repo, 'kind', a.kind, 'number', a.number))
         FROM github_alerts a WHERE a.state = 'open'), '[]'))"
}

const FOUND: &str =
    "jsonb_to_recordset(CAST(:found AS jsonb)) AS x(repo text, kind text, number bigint, what text,
    state text, reason text, severity text, url text, title text, project text, summary text)";

/// What GitHub said of alerts: `{repo, kind, number, what, state, reason,
/// severity, url, title, project, summary}`. Those that ended close their
/// task, once none on it is open. A new one goes on the open task about the
/// same thing, or makes one. An alert that is known makes nothing again,
/// whatever became of its task, unless it was over and is open once more.
pub(crate) async fn alerted(tx: &mut dyn Tx, found: &[Value]) -> Result<u64> {
    if found.is_empty() {
        return Ok(0);
    }
    let all = [("found", p(json!(found)))];
    let ended: Value = json(
        tx.query(
            &format!(
                "WITH e AS (UPDATE github_alerts a SET state = x.state, reason = x.reason FROM {FOUND}
                   WHERE (a.repo, a.kind, a.number) = (x.repo, x.kind, x.number)
                     AND a.state = 'open' AND x.state <> 'open' RETURNING a.issue_id)
                 SELECT CAST(COALESCE((SELECT jsonb_agg(DISTINCT issue_id) FROM e), '[]') AS text)"
            ),
            &all,
        )
        .await?,
    )?;
    let mut n = close(tx, &ended).await?;

    // New or open again, with the open task about the same thing, if there is one.
    let fresh: Vec<Value> = json(
        tx.query(
            &format!(
                "SELECT CAST(COALESCE((SELECT jsonb_agg(to_jsonb(x) || jsonb_build_object('task', t.id)
                   ORDER BY array_position(ARRAY['critical', 'high', 'medium', 'low'], x.severity), x.number)
                 FROM {FOUND}
                   LEFT JOIN github_alerts a ON (a.repo, a.kind, a.number) = (x.repo, x.kind, x.number)
                   LEFT JOIN LATERAL (SELECT i.id FROM github_alerts o JOIN issues i ON i.id = o.issue_id
                     WHERE (o.repo, o.kind, o.what) = (x.repo, x.kind, x.what) AND i.status NOT IN ('done', 'dropped')
                     ORDER BY i.created_at LIMIT 1) t ON true
                 WHERE x.state = 'open' AND a.state IS DISTINCT FROM 'open'
                   AND EXISTS (SELECT 1 FROM projects WHERE key = x.project)), '[]') AS text)"
            ),
            &all,
        )
        .await?,
    )?;
    // One task for each thing; the first of its alerts is the worst.
    let mut tasks: Vec<(Value, Value)> = Vec::new();
    let mut made: Vec<Value> = Vec::new();
    let mut joined: Vec<Value> = Vec::new();
    let mut filed: Vec<Value> = Vec::new();
    for mut a in fresh {
        let about = json!([a["repo"], a["kind"], a["what"]]);
        let known = tasks.iter().find(|(k, _)| *k == about);
        let task = match known {
            Some((_, t)) => t.clone(),
            None => {
                let severe = a["severity"].as_str().unwrap_or("");
                let mut t = json!({
                    "id": a["task"], "project": a["project"], "summary": a["summary"], "url": a["url"],
                    "priority": if severe == "critical" { "highest" } else { severe },
                    "status": if matches!(severe, "critical" | "high") { "ready" } else { "later" },
                });
                if t["id"].is_null() {
                    if made.len() == MAX_NEW {
                        continue;
                    }
                    t["id"] = json!(Uuid::new_v4());
                    t["n"] = json!(made.len());
                    made.push(t.clone());
                } else {
                    joined.push(t.clone());
                }
                tasks.push((about, t["id"].clone()));
                t["id"].clone()
            }
        };
        let on = filed.iter().filter(|f| f["task"] == task).count();
        a["task"] = task;
        a["linked"] = json!(on < MAX_LINKS);
        filed.push(a);
    }
    if filed.is_empty() {
        return Ok(n);
    }
    if !made.is_empty() {
        n += tx
            .exec(
                "WITH x AS (SELECT * FROM jsonb_to_recordset(CAST(:made AS jsonb)) AS x(id uuid, project text,
                     summary text, priority text, status text, n integer)),
                   c AS (UPDATE projects p SET next_number = p.next_number + k.many, active_at = now()
                     FROM (SELECT project, CAST(count(*) AS integer) AS many FROM x GROUP BY project) k
                     WHERE p.key = k.project RETURNING p.id, p.key, p.next_number - k.many AS first)
                 INSERT INTO issues (id, project_id, key, type, summary, description, status, priority, reporter_id,
                   done_when, labels, rank)
                 SELECT x.id, c.id, c.key || '-' || (c.first + row_number() OVER (PARTITION BY c.id ORDER BY x.n) - 1),
                   'task', x.summary, :about, x.status, x.priority, g.created_by,
                   jsonb_build_array(jsonb_build_object('text', CAST(:check AS text), 'evidence', NULL)),
                   '{security}', extract(epoch FROM now()) * 1000 + x.n
                 FROM x JOIN c ON c.key = x.project CROSS JOIN github_connections g",
                &[
                    ("made", p(json!(made))),
                    ("check", p(CHECK)),
                    (
                        "about",
                        p("GitHub raised the alerts linked here. This task moves to Done by itself when they are fixed on the \
                           default branch, or a leaked secret is marked as revoked. Dismiss them on GitHub, and it is dropped."),
                    ),
                ],
            )
            .await?;
    }
    let filed = [("filed", p(json!(filed)))];
    let x = "jsonb_to_recordset(CAST(:filed AS jsonb)) AS x(repo text, kind text, number bigint, what text, url text,
        title text, task uuid, linked boolean)";
    n += tx
        .exec(
            &format!(
                "INSERT INTO github_alerts (repo, kind, number, what, state, url, issue_id)
                 SELECT x.repo, x.kind, x.number, x.what, 'open', x.url, x.task FROM {x}
                 ON CONFLICT (workspace_id, repo, kind, number) DO UPDATE SET state = 'open', reason = '',
                   what = EXCLUDED.what, url = EXCLUDED.url, issue_id = EXCLUDED.issue_id"
            ),
            &filed,
        )
        .await?;
    tx.exec(
        &format!(
            "INSERT INTO issue_refs (issue_id, kind, url, title) SELECT x.task, 'url', x.url, x.title FROM {x}
             WHERE x.linked ON CONFLICT DO NOTHING"
        ),
        &filed,
    )
    .await?;
    if !joined.is_empty() {
        // Worse than what the task was about so far.
        let order = "ARRAY['highest', 'high', 'medium', 'low', 'lowest']";
        tx.exec(
            &format!(
                "UPDATE issues i SET priority = x.priority, updated_at = now(),
                   status = CASE WHEN i.status = 'later' THEN x.status ELSE i.status END
                 FROM jsonb_to_recordset(CAST(:joined AS jsonb)) AS x(id uuid, priority text, status text)
                 WHERE i.id = x.id AND array_position({order}, x.priority) < array_position({order}, i.priority)"
            ),
            &[("joined", p(json!(joined)))],
        )
        .await?;
    }
    Ok(n)
}

/// Close those of the tasks that have no open alert left: done if any was
/// fixed, dropped if all were dismissed. One with other checks that have no
/// evidence goes to Verify.
async fn close(tx: &mut dyn Tx, tasks: &Value) -> Result<u64> {
    if tasks.as_array().is_none_or(Vec::is_empty) {
        return Ok(0);
    }
    tx.exec(
        "UPDATE issues i SET updated_at = now(), done_when = w.checks,
           status = CASE WHEN f.url IS NULL THEN 'dropped' WHEN w.unmet THEN 'verify' ELSE 'done' END,
           resolution = CASE WHEN f.url IS NULL THEN 'Dismissed on GitHub, ' || f.why ELSE i.resolution END
         FROM (SELECT a.issue_id, max(a.url) FILTER (WHERE a.state = 'fixed') AS url,
             COALESCE(string_agg(DISTINCT a.reason, ', ') FILTER (WHERE a.state = 'dismissed'), '') AS why
           FROM github_alerts a WHERE a.issue_id IN (SELECT CAST(t AS uuid) FROM jsonb_array_elements_text(CAST(:tasks AS jsonb)) t)
           GROUP BY a.issue_id HAVING bool_and(a.state <> 'open')) f
         JOIN issues o ON o.id = f.issue_id
         CROSS JOIN LATERAL (SELECT COALESCE(jsonb_agg(v.d ORDER BY v.n), '[]') AS checks,
             COALESCE(bool_or(COALESCE(v.d->>'evidence', '') = ''), false) AS unmet
           FROM (SELECT c.n, CASE WHEN f.url IS NOT NULL AND c.d->>'text' = :check AND COALESCE(c.d->>'evidence', '') = ''
               THEN c.d || jsonb_build_object('evidence', f.url) ELSE c.d END AS d
             FROM jsonb_array_elements(o.done_when) WITH ORDINALITY c(d, n)) v) w
         WHERE i.id = f.issue_id AND i.status NOT IN ('done', 'dropped')",
        &[("tasks", p(tasks.clone())), ("check", p(CHECK))],
    )
    .await
}

/// A renamed repository: `old` in lower case, `new` as GitHub writes it.
pub(crate) async fn rename_alerts(tx: &mut dyn Tx, old: &str, new: &str) -> Result<u64> {
    let names = [("old", p(old)), ("new", p(new))];
    tx.exec(
        "DELETE FROM github_alerts a USING github_alerts o WHERE a.repo = :old AND o.repo = lower(:new)
           AND (o.kind, o.number) = (a.kind, a.number)",
        &names,
    )
    .await?;
    tx.exec(
        "UPDATE github_alerts SET repo = lower(:new) WHERE repo = :old",
        &names,
    )
    .await
}
