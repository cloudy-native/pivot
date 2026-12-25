//! Security alerts on GitHub, put into words for the tasks they become
//! (db/src/pivot/alerts.rs).
use ::github::{
    Error as Refused, Reader,
    alerts::{Alert, Kind, State},
};
use futures_util::future::join_all;
use serde_json::{Value, json};
use std::collections::{BTreeMap, BTreeSet};

/// Alerts passed on from one read. More than anyone has open, but for the first time with many repositories.
const MAX_ALERTS: usize = 1000;

/// The alerts of these repositories that are new or over, by their names now, as
/// `db::pivot::alerted` takes them. `repos` has the projects of each, the most
/// recently used first. None if GitHub didn't answer for all: the rest of a
/// read is still good, and alerts are asked for again.
pub async fn alerts(
    reader: &Reader,
    plan: &Value,
    repos: &BTreeMap<String, Vec<String>>,
    moved: &BTreeMap<String, String>,
) -> Option<Vec<Value>> {
    let now = |repo: &str| match moved.get(repo) {
        Some(new) => new.to_ascii_lowercase(),
        None => repo.to_owned(),
    };
    let known: BTreeSet<(String, &str, u64)> = plan["alerts"]["open"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|a| {
            Some((
                now(a["repo"].as_str()?),
                a["kind"].as_str()?,
                a["number"].as_u64()?,
            ))
        })
        .collect();
    let asked = repos
        .iter()
        .filter(|(repo, projects)| !moved.contains_key(*repo) && !projects.is_empty())
        .flat_map(|(repo, projects)| Kind::ALL.map(|k| (repo, &projects[0], k)))
        .filter(|(_, _, k)| reader.may_see(*k));
    let read = join_all(asked.map(async |(repo, project, kind)| {
        let mut all = reader.alerts(repo, kind, true).await?;
        let open: BTreeSet<u64> = all.iter().map(|a| a.number).collect();
        let gone = known
            .iter()
            .any(|(r, k, n)| r == repo && *k == kind.name() && !open.contains(n));
        // Not being among the open ones proves nothing: there may be more than a page.
        if gone {
            let over = reader.alerts(repo, kind, false).await?;
            all.extend(over.into_iter().filter(|a| !open.contains(&a.number)));
        }
        Ok(all
            .iter()
            .filter(|a| {
                a.state != State::Open || !known.contains(&(repo.clone(), kind.name(), a.number))
            })
            .map(|a| (a.state == State::Open, a.severity, said(repo, project, a)))
            .collect::<Vec<_>>())
    }))
    .await;
    let mut out = Vec::new();
    for r in read {
        match r {
            Ok(list) => out.extend(list),
            // Not one the app was given, or this kind is off there.
            Err(Refused::NotFound | Refused::NotAllowed(_)) => {}
            Err(e) => {
                tracing::warn!(error = %e, "GitHub alerts not read");
                return None;
            }
        }
    }
    // Those that are over first, then the worst.
    out.sort_by_key(|(open, severity, _)| (*open, *severity));
    out.truncate(MAX_ALERTS);
    Some(out.into_iter().map(|(_, _, a)| a).collect())
}

fn said(repo: &str, project: &str, a: &Alert) -> Value {
    let level = match a.severity.name() {
        "critical" => "Critical",
        "high" => "High",
        "medium" => "Medium",
        _ => "Low",
    };
    // What the task is about, its summary, and the title of the link to this alert.
    let (what, summary, title) = match a.kind {
        Kind::Dependabot => {
            let fix = match a.fixed_in.as_str() {
                "" => "no fix yet".to_owned(),
                v => format!("fixed in {v}"),
            };
            (
                format!("{}/{}", a.of, a.name),
                format!("Update {} ({}) for a security alert", a.name, a.of),
                format!("{level}: {} {}, {fix}", a.name, a.advisory),
            )
        }
        Kind::Code => {
            let by = match a.of.as_str() {
                "" => "code scanning",
                tool => tool,
            };
            (
                format!("{by} {}", a.name),
                format!("Fix {}, found by {by}", a.name),
                format!("{level}: {}, alert {}", a.name, a.number),
            )
        }
        Kind::Secret => (
            a.number.to_string(),
            format!("Revoke the {} leaked in {repo}", a.name),
            format!("Leaked: {}", a.name),
        ),
    };
    let (state, reason) = match &a.state {
        State::Open => ("open", ""),
        State::Fixed => ("fixed", ""),
        State::Dismissed(why) => ("dismissed", why.as_str()),
    };
    json!({
        "repo": repo, "kind": a.kind.name(), "number": a.number, "what": what, "state": state, "reason": reason,
        "severity": a.severity.name(), "url": a.url, "title": title, "project": project, "summary": summary,
    })
}
