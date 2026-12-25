//! Server side of the SPA's `Repository` interface (web/src/data/repo.ts).
//! Queries return JSON already in the SPA's shape.

use crate::{Db, Error, Result, Tx, finish, json, p, pivot, seed};
use serde::Deserialize;
use serde_json::Value;
use uuid::Uuid;

/// Who is calling, in which workspace.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
pub struct Ctx {
    pub ws: Uuid,
    pub me: Uuid,
    /// Set when an agent is acting for `me`: goes on the history of what it changes.
    #[serde(default)]
    pub agent: Option<Agent>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
pub struct Agent {
    /// The access token it came in with (`api_tokens.id`).
    pub token: Uuid,
    /// The session it says it is in. Only a claim until it is looked up in the workspace.
    #[serde(default)]
    pub session: Option<Uuid>,
}

/// Signed-in identity from the Cognito ID token.
#[derive(Debug, Clone)]
pub struct Identity {
    pub sub: String,
    pub email: String,
    /// Cognito's `email_verified`. An unverified address is never stored, so
    /// nobody can plant a workspace under someone else's.
    pub email_verified: bool,
}

impl Identity {
    fn display_name(&self) -> String {
        let local = self.email.split(['@', '+']).next().unwrap_or("").trim();
        let words: Vec<String> = local
            .split(['.', '_', '-', '+'])
            .filter(|w| !w.is_empty())
            .map(|w| {
                let mut c = w.chars();
                c.next()
                    .map(|f| f.to_uppercase().chain(c).collect())
                    .unwrap_or_default()
            })
            .collect();
        if words.is_empty() {
            "Me".into()
        } else {
            // members.name holds 200 at most; an address can be longer.
            words.join(" ").chars().take(100).collect()
        }
    }

    fn initials(name: &str) -> String {
        let i: String = name
            .split_whitespace()
            .filter_map(|w| w.chars().next())
            .take(2)
            .collect();
        i.to_uppercase()
    }
}

const CTX_SQL: &str = "SELECT CAST(json_build_object('ws', w.id, 'me', m.id) AS text)
  FROM workspaces w JOIN members m ON m.workspace_id = w.id AND m.sub = w.owner_sub
  WHERE w.owner_sub = :sub";

/// Find the caller's own workspace, creating and seeding it on first use
/// (sign-up creates no rows: the first API call does). Every account gets its
/// own; nobody is ever let into a workspace that belongs to another account.
pub async fn ensure_workspace(db: &Db, who: &Identity) -> Result<Ctx> {
    if let Some(ctx) = db.query(CTX_SQL, &[("sub", p(&who.sub))]).await? {
        return json(Some(ctx));
    }
    let mut tx = db.begin_admin().await?;
    let r = async {
        match claim_released(&mut *tx, who).await? {
            Some(ctx) => Ok(ctx),
            None => provision(&mut *tx, who).await,
        }
    }
    .await;
    match finish(tx, r).await {
        // Lost a race with a concurrent first request: use theirs.
        Err(Error::Conflict(_)) => json(db.query(CTX_SQL, &[("sub", p(&who.sub))]).await?),
        r => r,
    }
}

/// `owner_sub` of a workspace waiting for its owner's new account. Never a
/// Cognito `sub`, which is a bare UUID.
const RELEASED: &str = "released:";

/// Take over a workspace the operator released (`release_workspaces`): same
/// verified email, new `sub`. Matching on email alone is not enough: an
/// address can pass to someone else while the old account still exists.
async fn claim_released(tx: &mut dyn Tx, who: &Identity) -> Result<Option<Ctx>> {
    if !who.email_verified || who.email.is_empty() {
        return Ok(None);
    }
    let found = tx
        .query(
            "UPDATE workspaces SET owner_sub = :sub
             WHERE starts_with(owner_sub, :released) AND id = (
               SELECT w.id FROM workspaces w JOIN members m ON m.workspace_id = w.id AND m.sub = w.owner_sub
               WHERE starts_with(w.owner_sub, :released) AND lower(m.email) = lower(:email)
               ORDER BY w.created_at LIMIT 1)
             RETURNING CAST(id AS text)",
            &[
                ("sub", p(&who.sub)),
                ("email", p(&who.email)),
                ("released", p(RELEASED)),
            ],
        )
        .await?;
    let Some(ws) = found else { return Ok(None) };
    let me = tx
        .query(
            "UPDATE members SET sub = :sub
             WHERE workspace_id = CAST(:ws AS uuid) AND starts_with(sub, :released)
             RETURNING CAST(json_build_object('ws', workspace_id, 'me', id) AS text)",
            &[
                ("sub", p(&who.sub)),
                ("ws", p(&ws)),
                ("released", p(RELEASED)),
            ],
        )
        .await?;
    tracing::info!(ws, "released workspace claimed");
    Ok(Some(json(me)?))
}

/// Let the owner of the workspace signed up with `email` (or every owner, if
/// `None`) back in with a new account. For the operator, after restoring a
/// backup into a fresh stack, where every account is new: the next sign-in
/// with that verified email takes the workspace. Returns how many.
pub async fn release_workspaces(db: &Db, email: Option<&str>) -> Result<u64> {
    let mut tx = db.begin_admin().await?;
    let r = async {
        let ids: Value = json(
            tx.query(
                "WITH w AS (
                   SELECT w.id, w.owner_sub FROM workspaces w
                   JOIN members m ON m.workspace_id = w.id AND m.sub = w.owner_sub
                   WHERE m.email <> '' AND (CAST(:email AS text) IS NULL OR lower(m.email) = lower(:email))
                 ), mem AS (
                   UPDATE members m SET sub = CAST(:released AS text) || w.id FROM w
                   WHERE m.workspace_id = w.id AND m.sub = w.owner_sub
                 ), upd AS (
                   UPDATE workspaces x SET owner_sub = CAST(:released AS text) || w.id FROM w WHERE x.id = w.id
                   RETURNING x.id
                 )
                 SELECT CAST(COALESCE(json_agg(id), '[]') AS text) FROM upd",
                &[
                    ("email", email.map(str::to_owned)),
                    ("released", p(RELEASED)),
                ],
            )
            .await?,
        )?;
        Ok(ids.as_array().map_or(0, Vec::len) as u64)
    }
    .await;
    finish(tx, r).await
}

async fn provision(tx: &mut dyn Tx, who: &Identity) -> Result<Ctx> {
    let name = who.display_name();
    let ws: Uuid = json(
        tx.query(
            "INSERT INTO workspaces (name, owner_sub) VALUES (:name, :sub) RETURNING CAST(to_json(id) AS text)",
            &[("name", p(format!("{name}'s workspace"))), ("sub", p(&who.sub))],
        )
        .await?,
    )?;
    let me: Uuid = json(
        tx.query(
            "INSERT INTO members (workspace_id, sub, email, name, initials, color)
             VALUES (CAST(:ws AS uuid), :sub, :email, :name, :initials, '#3b5bdb')
             RETURNING CAST(to_json(id) AS text)",
            &[
                ("ws", p(ws)),
                ("sub", p(&who.sub)),
                (
                    "email",
                    Some(who.email.clone()).filter(|e| who.email_verified && !e.is_empty()),
                ),
                ("initials", p(Identity::initials(&name))),
                ("name", p(name)),
            ],
        )
        .await?,
    )?;
    tracing::info!(%ws, "provisioned workspace");
    Ok(Ctx {
        ws,
        me,
        agent: None,
    })
}

/// Run `f` in a transaction confined to the caller's workspace.
macro_rules! in_ws {
    ($db:expr, $ctx:expr, |$tx:ident| $body:expr) => {{
        let mut tx = $db.begin_as($ctx).await?;
        let r = {
            let $tx: &mut dyn Tx = &mut *tx;
            $body.await
        };
        finish(tx, r).await
    }};
}

pub async fn snapshot(db: &Db, ctx: Ctx) -> Result<Value> {
    in_ws!(db, ctx, |tx| async {
        json(
            tx.query(
                "SELECT CAST(jsonb_build_object(
                   'me', CAST(:me AS uuid),
                   'projects', COALESCE((SELECT jsonb_agg(project_json(p) ORDER BY p.key) FROM projects p), '[]'),
                   'users', COALESCE((SELECT jsonb_agg(member_json(m) ORDER BY m.name) FROM members m), '[]'),
                   'sprints', COALESCE((SELECT jsonb_agg(sprint_json(s) ORDER BY s.ord) FROM sprints s), '[]'),
                   'tracks', COALESCE((SELECT jsonb_agg(track_json(t) ORDER BY t.ord) FROM tracks t), '[]'),
                   'milestones', COALESCE((SELECT jsonb_agg(milestone_json(m) ORDER BY m.due NULLS LAST, m.name) FROM milestones m), '[]'),
                   'places', COALESCE((SELECT jsonb_agg(place_json(x) ORDER BY x.created_at) FROM places x), '[]'),
                   'artifacts', COALESCE((SELECT jsonb_agg(artifact_json(a) ORDER BY a.created_at DESC) FROM artifacts a), '[]'),
                   'issues', COALESCE((SELECT jsonb_agg(issue_json(i) ORDER BY i.rank) FROM issues i), '[]'),
                   'blocks', COALESCE((SELECT jsonb_agg(jsonb_build_object('from', l.from_id, 'to', l.to_id) ORDER BY l.from_id, l.to_id)
                     FROM issue_links l WHERE l.kind = 'blocks'), '[]'),
                   'builds', COALESCE((SELECT jsonb_agg(build_json(b) ORDER BY b.created_at) FROM builds b JOIN issues i ON i.id = b.issue_id
                     WHERE b.state <> 'passed' OR i.status NOT IN ('done', 'dropped')), '[]'),
                   'reviews', COALESCE((SELECT jsonb_agg(review_json(g) ORDER BY g.ref) FROM github_prs g WHERE g.waits), '[]')
                 ) AS text)",
                &[("me", p(ctx.me))],
            )
            .await?,
        )
    })
}

/// `NewIssue`: summary and projectId required; id optional (client-generated).
pub async fn create_issue(db: &Db, ctx: Ctx, body: &Value) -> Result<Value> {
    create_issue_with(db, ctx, body, &[], &[]).await
}

/// Create an issue with its links (`add_ref` bodies) and the issues that block it: all of it or nothing.
pub async fn create_issue_with(
    db: &Db,
    ctx: Ctx,
    body: &Value,
    refs: &[Value],
    blocked_by: &[Uuid],
) -> Result<Value> {
    let project = body["projectId"]
        .as_str()
        .ok_or_else(|| bad("projectId is required"))?
        .to_owned();
    in_ws!(db, ctx, |tx| async {
        let issue: Value = json(
            tx.query(
                "WITH n AS (
                   UPDATE projects SET next_number = next_number + 1
                   WHERE id = CAST(:project AS uuid)
                   RETURNING id, key, next_number - 1 AS num
                 ), j AS (SELECT CAST(:body AS jsonb) AS b)
                 INSERT INTO issues (id, project_id, key, type, summary, description, status, priority,
                   assignee_id, reporter_id, parent_id, sprint_id, points, track_id, milestone_id, needs_where,
                   done_when, resolution, superseded_by, labels, rank)
                 SELECT COALESCE(CAST(b->>'id' AS uuid), gen_random_uuid()), n.id, n.key || '-' || n.num,
                   COALESCE(b->>'type', 'task'), b->>'summary', COALESCE(b->>'description', ''),
                   COALESCE(b->>'status', 'ready'), COALESCE(b->>'priority', 'medium'),
                   CAST(b->>'assigneeId' AS uuid), CAST(:me AS uuid), CAST(b->>'parentId' AS uuid),
                   CAST(b->>'sprintId' AS uuid), CAST(b->>'points' AS numeric),
                   CAST(b->>'trackId' AS uuid), CAST(b->>'milestoneId' AS uuid), b->>'needsWhere',
                   COALESCE(b->'doneWhen', '[]'), COALESCE(b->>'resolution', ''), CAST(b->>'supersededBy' AS uuid),
                   ARRAY(SELECT jsonb_array_elements_text(COALESCE(b->'labels', '[]'))),
                   COALESCE(CAST(b->>'rank' AS float8), extract(epoch FROM now()) * 1000)
                 FROM n, j
                 RETURNING CAST(issue_json(issues) AS text)",
                &[("project", p(project)), ("body", p(body)), ("me", p(ctx.me))],
            )
            .await?,
        )?;
        let id: Uuid = issue["id"]
            .as_str()
            .and_then(|s| s.parse().ok())
            .ok_or(Error::NotFound)?;
        for r in refs {
            pivot::insert_ref(tx, id, r).await?;
        }
        for from in blocked_by {
            pivot::insert_block(tx, *from, id).await?;
        }
        Ok(issue)
    })
}

/// `IssuePatch`: only keys present change; `null` clears.
pub async fn update_issue(db: &Db, ctx: Ctx, id: Uuid, patch: &Value) -> Result<Value> {
    if !patch.is_object() {
        return Err(bad("patch must be an object"));
    }
    in_ws!(db, ctx, |tx| update_in(tx, ctx, id, patch))
}

/// Who holds a task in Doing, when `start` can't have it (0017_claims.sql).
pub struct Held(pub Value);

/// A task `start_issue` moved to Doing.
pub struct Started {
    pub task: Value,
    /// False without a known session: nothing was claimed.
    pub claimed: bool,
    /// The holder it was taken over from, if the claim was live.
    pub took: Option<Value>,
}

/// How long a claim lasts with nothing from its session on the task: History calls such a session stopped.
const CLAIM_QUIET: &str = "1 hour";

/// Move a task to Doing for an agent session, claiming it in the same transaction, so of two sessions starting it at
/// once exactly one wins. The other gets `Err(Held)` naming the holder, unless the claim is stale (its session ended or
/// went quiet on this task) or `take_over` is set, when the holder's claim is replaced. Without a known session (a person,
/// or an agent that didn't check in) nothing is claimed.
pub async fn start_issue(
    db: &Db,
    ctx: Ctx,
    id: Uuid,
    take_over: bool,
) -> Result<std::result::Result<Started, Held>> {
    let session = ctx.agent.and_then(|a| a.session);
    in_ws!(db, ctx, |tx| async {
        let mut took = None;
        // A session id is only the client's word until found in this workspace.
        let session = match session {
            Some(sid) => {
                let known: Value = json(
                    tx.query(
                        "SELECT CAST(to_jsonb(EXISTS (SELECT 1 FROM sessions WHERE id = CAST(:sid AS uuid))) AS text)",
                        &[("sid", p(sid))],
                    )
                    .await?,
                )?;
                (known == true).then_some(sid)
            }
            None => None,
        };
        if let Some(sid) = session {
            // The row lock taken here is held until commit: a second start waits, then sees this claim.
            let r: Value = json(
                tx.query(
                    "WITH h AS (SELECT i.id, i.claimed_by AS prev,
                         COALESCE(i.status = 'doing' AND i.claimed_by IS NOT NULL AND i.claimed_by <> CAST(:sid AS uuid)
                          AND EXISTS (SELECT 1 FROM sessions s WHERE s.id = i.claimed_by AND s.ended_at IS NULL)
                          AND GREATEST(i.claimed_at, (SELECT max(c.at) FROM changes c
                                 WHERE c.workspace_id = i.workspace_id AND c.issue_id = i.id AND c.session_id = i.claimed_by))
                              > now() - CAST(:quiet AS interval), false) AS live
                       FROM issues i WHERE i.id = CAST(:id AS uuid) FOR UPDATE),
                     u AS (UPDATE issues i SET claimed_by = CAST(:sid AS uuid), claimed_at = now()
                       FROM h WHERE i.id = h.id AND (NOT h.live OR CAST(:force AS boolean))
                       RETURNING i.id)
                     SELECT CAST(COALESCE((SELECT jsonb_build_object(
                         'claimed', EXISTS (SELECT 1 FROM u),
                         'live', h.live,
                         'holder', (SELECT jsonb_build_object('session', s.id, 'agent', s.agent, 'model', s.model,
                             'branch', s.branch, 'device', s.device, 'startedAt', iso(s.started_at),
                             'lastActivity', iso(GREATEST(i.claimed_at, (SELECT max(c.at) FROM changes c
                               WHERE c.workspace_id = i.workspace_id AND c.issue_id = i.id AND c.session_id = s.id))))
                           FROM issues i JOIN sessions s ON s.id = h.prev WHERE i.id = h.id AND s.id <> CAST(:sid AS uuid)))
                       FROM h), 'null') AS text)",
                    &[
                        ("id", p(id)),
                        ("sid", p(sid)),
                        ("force", p(take_over)),
                        ("quiet", p(CLAIM_QUIET)),
                    ],
                )
                .await?,
            )?;
            if r.is_null() {
                return Err(Error::NotFound);
            }
            if r["claimed"] != true {
                return Ok(Err(Held(r["holder"].clone())));
            }
            if r["live"] == true {
                took = Some(r["holder"].clone());
            }
        }
        let task = update_in(tx, ctx, id, &serde_json::json!({ "status": "doing" })).await?;
        Ok(Ok(Started {
            task,
            claimed: session.is_some(),
            took,
        }))
    })
}

async fn update_in(tx: &mut dyn Tx, ctx: Ctx, id: Uuid, patch: &Value) -> Result<Value> {
    let saved: Value = json(
            tx.query(
                "WITH j AS (SELECT CAST(:patch AS jsonb) AS b)
                 UPDATE issues SET
                   type = CASE WHEN b->'type' IS NOT NULL THEN b->>'type' ELSE type END,
                   summary = CASE WHEN b->'summary' IS NOT NULL THEN b->>'summary' ELSE summary END,
                   description = CASE WHEN b->'description' IS NOT NULL THEN COALESCE(b->>'description', '') ELSE description END,
                   status = CASE WHEN b->'status' IS NOT NULL THEN b->>'status' ELSE status END,
                   priority = CASE WHEN b->'priority' IS NOT NULL THEN b->>'priority' ELSE priority END,
                   assignee_id = CASE WHEN b->'assigneeId' IS NOT NULL THEN CAST(b->>'assigneeId' AS uuid) ELSE assignee_id END,
                   parent_id = CASE WHEN b->'parentId' IS NOT NULL THEN CAST(b->>'parentId' AS uuid) ELSE parent_id END,
                   sprint_id = CASE WHEN b->'sprintId' IS NOT NULL THEN CAST(b->>'sprintId' AS uuid) ELSE sprint_id END,
                   points = CASE WHEN b->'points' IS NOT NULL THEN CAST(b->>'points' AS numeric) ELSE points END,
                   labels = CASE WHEN b->'labels' IS NOT NULL
                     THEN ARRAY(SELECT jsonb_array_elements_text(b->'labels')) ELSE labels END,
                   rank = CASE WHEN b->'rank' IS NOT NULL THEN CAST(b->>'rank' AS float8) ELSE rank END,
                   track_id = CASE WHEN b ? 'trackId' THEN CAST(b->>'trackId' AS uuid) ELSE track_id END,
                   milestone_id = CASE WHEN b ? 'milestoneId' THEN CAST(b->>'milestoneId' AS uuid) ELSE milestone_id END,
                   needs_where = CASE WHEN b ? 'needsWhere' THEN b->>'needsWhere' ELSE needs_where END,
                   needs_step = CASE WHEN b ? 'needsStep' THEN COALESCE(b->>'needsStep', '') ELSE needs_step END,
                   needs_choices = CASE WHEN b ? 'needsChoices' THEN COALESCE(b->'needsChoices', '[]') ELSE needs_choices END,
                   answered = CASE WHEN b ? 'answered' THEN NULLIF(b->'answered', 'null') || jsonb_build_object('at', iso(now())) ELSE answered END,
                   done_when = CASE WHEN b ? 'doneWhen' THEN COALESCE(b->'doneWhen', '[]') ELSE done_when END,
                   resolution = CASE WHEN b ? 'resolution' THEN COALESCE(b->>'resolution', '') ELSE resolution END,
                   superseded_by = CASE WHEN b ? 'supersededBy' THEN CAST(b->>'supersededBy' AS uuid) ELSE superseded_by END,
                   project_id = CASE WHEN b ? 'projectId' THEN CAST(b->>'projectId' AS uuid) ELSE project_id END,
                   updated_at = now()
                 FROM j WHERE id = CAST(:id AS uuid)
                 RETURNING CAST(issue_json(issues) AS text)",
                &[("patch", p(patch)), ("id", p(id))],
            )
            .await?,
        )?;
    if patch["answered"].is_object() {
        log_answer(tx, ctx, id, &patch["answered"]).await?;
    }
    Ok(saved)
}

/// Keep the human's answer to a Needs you step with the task: a note if they
/// answered in the app, a log entry if their agent wrote it down. Answering
/// again after an undo adds nothing.
async fn log_answer(tx: &mut dyn Tx, ctx: Ctx, issue: Uuid, answered: &Value) -> Result<()> {
    let text = |k: &str| answered[k].as_str().unwrap_or("").trim().to_owned();
    let (step, answer) = (text("step"), text("answer"));
    if answer.is_empty() {
        return Err(bad("an answer needs some text"));
    }
    let mut body = format!("**Answered** {answer}");
    if !step.is_empty() {
        body.push_str(&format!("\n**Step** {step}"));
    }
    tx.exec(
        "INSERT INTO comments (issue_id, author_id, body, kind, session_id)
         SELECT CAST(:issue AS uuid), CAST(:me AS uuid), :body, :kind,
           (SELECT id FROM sessions WHERE id = CAST(:session AS uuid))
         WHERE NOT EXISTS (SELECT 1 FROM comments WHERE issue_id = CAST(:issue AS uuid) AND body = :body
           AND created_at > now() - interval '1 hour')",
        &[
            ("issue", p(issue)),
            ("me", p(ctx.me)),
            ("body", p(&body)),
            ("kind", p(if ctx.agent.is_some() { "log" } else { "note" })),
            (
                "session",
                ctx.agent.and_then(|a| a.session).map(|s| s.to_string()),
            ),
        ],
    )
    .await?;
    Ok(())
}

/// Delete a task. It stays in the trash, whole, for 30 days (0010_trash.sql).
pub async fn delete_issue(db: &Db, ctx: Ctx, id: Uuid) -> Result<()> {
    in_ws!(db, ctx, |tx| async {
        tx.query(
            "SELECT CAST(trash_issue(CAST(:id AS uuid)) AS text)",
            &[("id", p(id))],
        )
        .await?;
        Ok(())
    })
}

/// Bring a deleted issue back (undo): from the trash with its notes, log,
/// links, blocks and Today rows, else from the body alone.
pub async fn restore_issue(db: &Db, ctx: Ctx, id: Uuid, issue: &Value) -> Result<Value> {
    if issue["id"].as_str() != Some(&id.to_string()) {
        return Err(bad("id in body does not match the URL"));
    }
    in_ws!(db, ctx, |tx| async {
        // One "restored" entry in the history, not one for each row that comes back.
        tx.query("SELECT set_config('app.restoring', 'on', true)", &[])
            .await?;
        let whole: bool = json(
            tx.query(
                "SELECT CAST(restore_issue_trash(CAST(:id AS uuid)) AS text)",
                &[("id", p(id))],
            )
            .await?,
        )?;
        if whole {
            return json(
                tx.query(
                    "SELECT CAST(issue_json(i) AS text) FROM issues i WHERE i.id = CAST(:id AS uuid)",
                    &[("id", p(id))],
                )
                .await?,
            );
        }
        json(
            tx.query(
                "WITH j AS (SELECT CAST(:issue AS jsonb) AS b)
                 INSERT INTO issues (id, project_id, key, type, summary, description, status, priority,
                   assignee_id, reporter_id, parent_id, sprint_id, points, track_id, milestone_id, needs_where,
                   needs_step, needs_choices, answered,
                   done_when, resolution, superseded_by, labels, rank, created_at, updated_at)
                 SELECT CAST(b->>'id' AS uuid), CAST(b->>'projectId' AS uuid), b->>'key', b->>'type',
                   b->>'summary', COALESCE(b->>'description', ''), b->>'status', b->>'priority',
                   CAST(b->>'assigneeId' AS uuid), CAST(b->>'reporterId' AS uuid), CAST(b->>'parentId' AS uuid),
                   CAST(b->>'sprintId' AS uuid), CAST(b->>'points' AS numeric),
                   CAST(b->>'trackId' AS uuid), CAST(b->>'milestoneId' AS uuid), b->>'needsWhere',
                   COALESCE(b->>'needsStep', ''), COALESCE(NULLIF(b->'needsChoices', 'null'), '[]'), NULLIF(b->'answered', 'null'),
                   COALESCE(b->'doneWhen', '[]'), COALESCE(b->>'resolution', ''), CAST(b->>'supersededBy' AS uuid),
                   ARRAY(SELECT jsonb_array_elements_text(COALESCE(b->'labels', '[]'))), CAST(b->>'rank' AS float8),
                   COALESCE(CAST(b->>'createdAt' AS timestamptz), now()), now()
                 FROM j
                 RETURNING CAST(issue_json(issues) AS text)",
                &[("issue", p(issue))],
            )
            .await?,
        )
    })
}

pub async fn list_comments(db: &Db, ctx: Ctx, issue: Uuid) -> Result<Value> {
    in_ws!(db, ctx, |tx| async {
        json(
            tx.query(
                "SELECT CAST(COALESCE(jsonb_agg(comment_json(c) ORDER BY c.created_at), '[]') AS text)
                 FROM comments c WHERE c.issue_id = CAST(:issue AS uuid)",
                &[("issue", p(issue))],
            )
            .await?,
        )
    })
}

pub async fn add_comment(db: &Db, ctx: Ctx, issue: Uuid, body: &str) -> Result<Value> {
    in_ws!(db, ctx, |tx| async {
        let c = json(
            tx.query(
                "INSERT INTO comments (issue_id, author_id, body)
                 VALUES (CAST(:issue AS uuid), CAST(:me AS uuid), :body)
                 RETURNING CAST(comment_json(comments) AS text)",
                &[("issue", p(issue)), ("me", p(ctx.me)), ("body", p(body))],
            )
            .await?,
        )?;
        pivot::touch_issue(tx, issue).await?;
        Ok(c)
    })
}

/// The caller's own preferences (`priorities`, `workStyle`, `persona`); only
/// keys present change, `persona: null` clears it. Returns the member.
pub async fn update_profile(db: &Db, ctx: Ctx, patch: &Value) -> Result<Value> {
    let Some(obj) = patch.as_object() else {
        return Err(bad("patch must be an object"));
    };
    for (k, v) in obj {
        match (k.as_str(), v) {
            ("priorities" | "workStyle" | "timeZone", Value::String(_))
            | ("persona", Value::String(_) | Value::Null) => {}
            _ => return Err(bad(&format!("cannot set {k} here"))),
        }
    }
    in_ws!(db, ctx, |tx| async {
        json(
            tx.query(
                "WITH j AS (SELECT CAST(:patch AS jsonb) AS b)
                 UPDATE members SET
                   priorities = CASE WHEN b->'priorities' IS NOT NULL THEN b->>'priorities' ELSE priorities END,
                   work_style = CASE WHEN b->'workStyle' IS NOT NULL THEN b->>'workStyle' ELSE work_style END,
                   persona = CASE WHEN b->'persona' IS NOT NULL THEN b->>'persona' ELSE persona END,
                   time_zone = CASE WHEN b ? 'timeZone' AND EXISTS (SELECT 1 FROM pg_timezone_names z WHERE z.name = b->>'timeZone')
                     THEN b->>'timeZone' ELSE time_zone END
                 FROM j WHERE id = CAST(:me AS uuid)
                 RETURNING CAST(member_json(members) AS text)",
                &[("patch", p(patch)), ("me", p(ctx.me))],
            )
            .await?,
        )
    })
}

/// How the caller works, for their agents: `priorities`, `workStyle` and
/// `persona`, leaving out what they haven't filled in.
pub async fn how_i_work(db: &Db, ctx: Ctx) -> Result<Value> {
    in_ws!(db, ctx, |tx| async {
        json(
            tx.query(
                "SELECT CAST(jsonb_strip_nulls(jsonb_build_object(
                   'priorities', NULLIF(btrim(priorities), ''),
                   'workStyle', NULLIF(btrim(work_style), ''),
                   'persona', persona)) AS text)
                 FROM members WHERE id = CAST(:me AS uuid)",
                &[("me", p(ctx.me))],
            )
            .await?,
        )
    })
}

/// Add the demo projects. Only to a workspace without projects.
pub async fn add_demo(db: &Db, ctx: Ctx) -> Result<()> {
    in_ws!(db, ctx, |tx| async {
        let empty: bool = json(
            tx.query(
                "SELECT CAST(NOT EXISTS (SELECT 1 FROM projects) AS text)",
                &[],
            )
            .await?,
        )?;
        if !empty {
            return Err(Error::Conflict(
                "Demo projects can only be added while there are no projects".into(),
            ));
        }
        seed::insert(tx, ctx.ws, ctx.me).await
    })
}

/// Delete the demo projects and everything in them; the rest stays.
pub async fn remove_demo(db: &Db, ctx: Ctx) -> Result<()> {
    in_ws!(db, ctx, |tx| async {
        // Deleting a project keeps its sessions; these are made up too.
        tx.exec(
            "DELETE FROM sessions WHERE project_id IN (SELECT id FROM projects WHERE demo)",
            &[],
        )
        .await?;
        tx.exec("DELETE FROM projects WHERE demo", &[]).await?;
        Ok(())
    })
}

/// Wipe and reseed the caller's workspace. Dev stages only.
pub async fn reset_workspace(db: &Db, ctx: Ctx) -> Result<()> {
    seed::reset_allowed()?;
    let mut tx = db.begin_admin().await?;
    let r = seed::reset(&mut *tx, ctx.ws, ctx.me).await;
    finish(tx, r).await
}

/// Reset every workspace whose owner has `email` (or all, if `None`). Only where `reset_allowed`.
pub async fn reset_by_email(db: &Db, email: Option<&str>) -> Result<Vec<Ctx>> {
    seed::reset_allowed()?;
    let ctxs: Vec<Ctx> = json(
        db.query(
            "SELECT CAST(COALESCE(json_agg(json_build_object('ws', w.id, 'me', m.id)), '[]') AS text)
             FROM workspaces w JOIN members m ON m.workspace_id = w.id AND m.sub = w.owner_sub
             WHERE CAST(:email AS text) IS NULL OR lower(m.email) = lower(:email)",
            &[("email", email.map(str::to_owned))],
        )
        .await?,
    )?;
    for ctx in &ctxs {
        let mut tx = db.begin_admin().await?;
        let r = seed::reset(&mut *tx, ctx.ws, ctx.me).await;
        finish(tx, r).await?;
    }
    Ok(ctxs)
}

fn bad(m: &str) -> Error {
    Error::BadRequest(m.into())
}

#[cfg(test)]
mod tests {
    use super::Identity;

    #[test]
    fn names_from_email() {
        let who = Identity {
            sub: "s".into(),
            email: "jane.doe+pivot@example.com".into(),
            email_verified: true,
        };
        assert_eq!(who.display_name(), "Jane Doe");
        assert_eq!(Identity::initials("Jane Doe"), "JD");
    }
}
