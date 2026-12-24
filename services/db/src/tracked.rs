//! Issues brought in from another tracker (GitHub, Linear), a page at a time.
//! Only new ones: a task that is here already is left as it is, whatever
//! happened to it there since.

use crate::{Db, Result, Tx, changes, finish, json, p, repo::Ctx};
use serde_json::{Value, json};
use std::collections::HashSet;
use uuid::Uuid;

/// The project the issues go to; made with the first of them.
pub struct Project<'a> {
    pub id: Uuid,
    pub name: &'a str,
    /// Used if it is free and valid; else one is made from the name.
    pub key: Option<&'a str>,
    pub external: Value,
}

/// An issue: `id`, `number`, `type`, `summary`, `description`, `status`,
/// `priority`, `labels`, `created_at`, `updated_at` and `external`.
pub type Row = Value;

/// Keep each JSON parameter well under Data API request limits.
const CHUNK_BYTES: usize = 256 * 1024;

/// Add what isn't here yet, with one entry in the history. `{project, added}`,
/// where project is null if none of its issues was ever brought in.
pub async fn add(db: &Db, ctx: Ctx, to: &Project<'_>, rows: Vec<Row>, from: &str) -> Result<Value> {
    let mut tx = db.begin_bulk(ctx.ws).await?;
    let r = add_in(&mut *tx, ctx, to, rows, from).await;
    finish(tx, r).await
}

async fn add_in(
    tx: &mut dyn Tx,
    ctx: Ctx,
    to: &Project<'_>,
    mut rows: Vec<Row>,
    from: &str,
) -> Result<Value> {
    let ids: Vec<&Value> = rows.iter().map(|r| &r["id"]).collect();
    let known: HashSet<String> = json(
        tx.query(
            "SELECT CAST(COALESCE(jsonb_agg(i.id), '[]') AS text) FROM issues i
             WHERE i.id IN (SELECT CAST(x AS uuid) FROM jsonb_array_elements_text(CAST(:ids AS jsonb)) x)",
            &[("ids", p(json!(ids)))],
        )
        .await?,
    )?;
    rows.retain(|r| r["id"].as_str().is_some_and(|id| !known.contains(id)));
    if !rows.is_empty() {
        tx.exec(
            "INSERT INTO projects (id, key, name, stage, external)
             SELECT CAST(:id AS uuid),
               CASE WHEN CAST(:key AS text) ~ '^[A-Z][A-Z0-9]{1,9}$' AND NOT EXISTS (SELECT 1 FROM projects WHERE key = :key)
                 THEN :key ELSE pivot_key(app_ws(), :name) END,
               :name, 'building', CAST(:external AS jsonb)
             ON CONFLICT (id) DO NOTHING",
            &[
                ("id", p(to.id)),
                ("key", to.key.map(str::to_owned)),
                ("name", p(to.name)),
                ("external", p(&to.external)),
            ],
        )
        .await?;
    }
    let project = tx
        .query(
            "SELECT CAST(jsonb_build_object('id', id, 'key', key, 'name', name, 'next', next_number) AS text)
             FROM projects WHERE id = CAST(:id AS uuid) FOR UPDATE",
            &[("id", p(to.id))],
        )
        .await?;
    let Some(project) = project else {
        return Ok(json!({ "project": null, "added": 0 }));
    };
    let mut project: Value = json(Some(project))?;
    let mut added = 0;
    if !rows.is_empty() {
        number(tx, &mut project, &mut rows).await?;
        for chunk in chunks(rows) {
            added += insert(tx, ctx, to.id, chunk).await?;
        }
        tx.exec(
            "UPDATE projects SET next_number = GREATEST(next_number, CAST(:next AS integer)) WHERE id = CAST(:id AS uuid)",
            &[("next", p(&project["next"])), ("id", p(to.id))],
        )
        .await?;
    }
    if added > 0 {
        let title = format!(
            "{added} issue{} from {from}",
            if added == 1 { "" } else { "s" }
        );
        changes::imported(tx, ctx.me, Uuid::new_v4(), &title).await?;
    }
    if let Some(p) = project.as_object_mut() {
        p.remove("next");
    }
    Ok(json!({ "project": project, "added": added }))
}

/// Give each row its key: its own number, unless a task made here has that one.
async fn number(tx: &mut dyn Tx, project: &mut Value, rows: &mut [Row]) -> Result<()> {
    let key = project["key"].as_str().unwrap_or("").to_owned();
    let of = |n: i64| format!("{key}-{n}");
    let theirs = |r: &Row| r["number"].as_i64().unwrap_or(0);
    let wanted: Vec<String> = rows.iter().map(|r| of(theirs(r))).collect();
    let taken: HashSet<String> = json(
        tx.query(
            "SELECT CAST(COALESCE(jsonb_agg(i.key), '[]') AS text) FROM issues i
             WHERE i.key IN (SELECT jsonb_array_elements_text(CAST(:keys AS jsonb)))",
            &[("keys", p(json!(wanted)))],
        )
        .await?,
    )?;
    let last = rows.iter().map(theirs).max().unwrap_or(0);
    let mut next = project["next"].as_i64().unwrap_or(1).max(last + 1);
    for (row, want) in rows.iter_mut().zip(wanted) {
        row["key"] = if taken.contains(&want) {
            next += 1;
            json!(of(next - 1))
        } else {
            json!(want)
        };
    }
    project["next"] = json!(next);
    Ok(())
}

fn chunks(rows: Vec<Row>) -> Vec<Vec<Row>> {
    let mut out: Vec<Vec<Row>> = vec![Vec::new()];
    let mut size = 0;
    for r in rows {
        let n = r.to_string().len();
        if size + n > CHUNK_BYTES && size > 0 {
            out.push(Vec::new());
            size = 0;
        }
        size += n;
        out.last_mut().expect("never empty").push(r);
    }
    out
}

async fn insert(tx: &mut dyn Tx, ctx: Ctx, project: Uuid, rows: Vec<Row>) -> Result<u64> {
    tx.exec(
        "INSERT INTO issues (id, project_id, key, type, summary, description, status, priority, reporter_id,
           labels, rank, created_at, updated_at, external)
         SELECT x.id, CAST(:project AS uuid), x.key, x.type, x.summary, x.description, x.status, x.priority,
           CAST(:me AS uuid), ARRAY(SELECT jsonb_array_elements_text(x.labels)), x.number * 1000,
           COALESCE(x.created_at, now()), COALESCE(x.updated_at, now()), x.external
         FROM jsonb_to_recordset(CAST(:rows AS jsonb))
           AS x(id uuid, number bigint, key text, type text, summary text, description text, status text,
             priority text, labels jsonb, created_at timestamptz, updated_at timestamptz, external jsonb)
         ON CONFLICT (id) DO NOTHING",
        &[
            ("project", p(project)),
            ("me", p(ctx.me)),
            ("rows", p(json!(rows))),
        ],
    )
    .await
}
