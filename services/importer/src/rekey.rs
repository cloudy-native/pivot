//! Re-keying imported tasks: give every task in the imported projects its
//! project's key, in Jira order, numbering on from the project's next number.
//!
//! Jira keys are per Jira project (DIN-12), but once epics become projects a
//! task lives in a project with another key. With the `rekey` option an
//! import renames such tasks (DIN-12 becomes PAY-3) and keeps the old key as
//! an alias, so commits, PRs and notes that say DIN-12 still find it.
//!
//! One planner serves both runs: the real run feeds it what the database
//! holds after conversion; the preview feeds it a simulation of the same
//! conversion from what it read, so the preview shows the keys the import
//! will give.

use crate::report::{RekeyProject, RekeySample, Report};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use uuid::Uuid;

/// Import options stored on the job.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Options {
    /// Give imported tasks their project's key.
    pub rekey: bool,
    /// Project id -> key to give that project first (rename on demand).
    pub keys: HashMap<Uuid, String>,
}

/// A project key Stephen accepts (projects.key's check).
pub fn valid_key(k: &str) -> bool {
    let b = k.as_bytes();
    (2..=10).contains(&b.len())
        && b[0].is_ascii_uppercase()
        && b.iter()
            .all(|c| c.is_ascii_uppercase() || c.is_ascii_digit())
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectIn {
    pub id: Uuid,
    pub name: String,
    pub key: String,
    pub next: i64,
    /// Exists in Stephen already (else the import creates it).
    #[serde(default = "yes")]
    pub exists: bool,
}

fn yes() -> bool {
    true
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskIn {
    pub id: Uuid,
    pub project: Uuid,
    pub key: String,
    /// Its Jira key, for imported tasks: they are numbered in Jira order.
    pub jira: Option<String>,
    /// ISO time, for tasks made in Stephen.
    #[serde(default)]
    pub created: String,
}

#[derive(Debug, Clone, Default, PartialEq)]
pub struct Plan {
    /// Project id -> new key.
    pub project_keys: Vec<(Uuid, String)>,
    /// Task id -> new key.
    pub renames: Vec<(Uuid, String)>,
    /// Project id -> next number afterwards.
    pub next: Vec<(Uuid, i64)>,
    pub summary: Vec<RekeyProject>,
}

const SAMPLES: usize = 3;

fn number(key: &str) -> Option<i64> {
    key.rsplit_once('-').and_then(|(_, n)| n.parse().ok())
}

fn prefix(key: &str) -> &str {
    key.rsplit_once('-').map_or(key, |(p, _)| p)
}

/// Work out new keys. `others`: keys of projects outside the plan.
pub fn plan(
    projects: &[ProjectIn],
    tasks: &[TaskIn],
    overrides: &HashMap<Uuid, String>,
    others: &[String],
    rep: &mut Report,
) -> Plan {
    let mut out = Plan::default();
    // Final project keys: an override when valid and free, else the current key.
    let mut keys: HashMap<Uuid, String> = projects.iter().map(|p| (p.id, p.key.clone())).collect();
    for p in projects {
        let Some(want) = overrides.get(&p.id).map(|k| k.trim().to_ascii_uppercase()) else {
            continue;
        };
        if want == p.key {
            continue;
        }
        let clash = others.contains(&want)
            || projects
                .iter()
                .any(|q| q.id != p.id && (q.key == want || keys[&q.id] == want));
        if !valid_key(&want) {
            rep.warn(format!(
                "{want} isn't a valid project key (2 to 10 capital letters and digits, starting with a letter); {} keeps {}",
                p.name, p.key
            ));
        } else if clash {
            rep.warn(format!(
                "Project key {want} is taken; {} keeps {}",
                p.name, p.key
            ));
        } else {
            keys.insert(p.id, want.clone());
            out.project_keys.push((p.id, want));
        }
    }

    let mut by_project: HashMap<Uuid, Vec<&TaskIn>> = HashMap::new();
    for t in tasks {
        by_project.entry(t.project).or_default().push(t);
    }
    for p in projects {
        let key = &keys[&p.id];
        let mine = by_project.remove(&p.id).unwrap_or_default();
        let (keep, mut move_): (Vec<&TaskIn>, Vec<&TaskIn>) =
            mine.iter().partition(|t| prefix(&t.key) == key);
        let taken: HashSet<&str> = keep.iter().map(|t| t.key.as_str()).collect();
        // Imported first in Jira order, then tasks made here, oldest first.
        move_.sort_by(|a, b| {
            let ja = a.jira.as_deref().and_then(number);
            let jb = b.jira.as_deref().and_then(number);
            (ja.is_none(), ja, &a.created, a.id).cmp(&(jb.is_none(), jb, &b.created, b.id))
        });
        // A renamed project starts over after its kept tasks; otherwise
        // numbering carries on, so no number is ever given twice.
        let mut n = if *key != p.key {
            keep.iter()
                .filter_map(|t| number(&t.key))
                .max()
                .unwrap_or(0)
                + 1
        } else {
            let top = keep
                .iter()
                .filter_map(|t| number(&t.key))
                .max()
                .unwrap_or(0);
            p.next.max(top + 1)
        };
        let mut samples = Vec::new();
        for t in &move_ {
            while taken.contains(format!("{key}-{n}").as_str()) {
                n += 1;
            }
            let new = format!("{key}-{n}");
            if samples.len() < SAMPLES {
                samples.push(RekeySample {
                    from: t.key.clone(),
                    number: n,
                });
            }
            out.renames.push((t.id, new));
            n += 1;
        }
        let next = if *key != p.key { n } else { n.max(p.next) };
        if next != p.next {
            out.next.push((p.id, next));
        }
        out.summary.push(RekeyProject {
            id: p.id,
            name: p.name.clone(),
            key: key.clone(),
            was: (*key != p.key).then(|| p.key.clone()),
            new: !p.exists,
            tasks: mine.len() as u64,
            renamed: move_.len() as u64,
            samples,
        });
    }
    out.summary.sort_by(|a, b| a.key.cmp(&b.key));
    out
}

/// The key `pivot_key()` (migration 0005) gives a project converted from an
/// epic: initials of up to four words, else the first four letters; a
/// number on the end when taken. Mirrors the SQL, for the preview.
pub fn pivot_key(name: &str, taken: &[String]) -> String {
    let cleaned: String = name
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == ' ' {
                c
            } else {
                ' '
            }
        })
        .collect::<String>()
        .to_ascii_uppercase();
    let words: Vec<&str> = cleaned.trim_matches(' ').split_whitespace().collect();
    let mut base: String = if words.len() >= 2 {
        words
            .iter()
            .take(4)
            .filter_map(|w| w.chars().next())
            .collect()
    } else {
        words
            .first()
            .map(|w| w.chars().take(4).collect())
            .unwrap_or_default()
    };
    base = base
        .trim_start_matches(|c: char| !c.is_ascii_uppercase())
        .to_string();
    if base.len() < 2 {
        base = format!("P{base}X").chars().take(2).collect();
    }
    let mut k = base.clone();
    let mut n = 1;
    while taken.contains(&k) {
        n += 1;
        let d = n.to_string();
        k = format!("{}{d}", &base[..base.len().min(10 - d.len())]);
    }
    k
}

/// What the preview read, enough to simulate the conversion.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Node {
    pub id: Uuid,
    pub jira: String,
    pub key: String,
    pub parent: Option<String>,
    pub kind: String,
    /// Epics only: the name its project gets.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub name: String,
    /// Index into the report's projects.
    pub project: usize,
}

/// What Stephen holds now in the projects an import touches.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(default)]
pub struct Existing {
    pub projects: Vec<ProjectIn>,
    pub tasks: Vec<TaskIn>,
    pub tracks: Vec<Uuid>,
    /// Keys of every other project.
    pub others: Vec<String>,
}

/// The preview's inputs: Stephen as it would be after the import converts
/// epics to projects and stories with children to tracks.
pub fn simulate(nodes: &[Node], now: &Existing, rep: &Report) -> (Vec<ProjectIn>, Vec<TaskIn>) {
    let mut projects = now.projects.clone();
    let has = |ps: &[ProjectIn], id: Uuid| ps.iter().any(|p| p.id == id);
    for jp in &rep.projects {
        if !has(&projects, jp.pivot_id) {
            projects.push(ProjectIn {
                id: jp.pivot_id,
                name: jp.name.clone(),
                key: jp.pivot_key.clone(),
                next: 1,
                exists: false,
            });
        }
    }
    let by_jira: HashMap<&str, &Node> = nodes.iter().map(|n| (n.jira.as_str(), n)).collect();
    let parents: HashSet<&str> = nodes.iter().filter_map(|n| n.parent.as_deref()).collect();
    // New epics become projects, in the order conversion takes them.
    for n in nodes.iter().filter(|n| n.kind == "epic") {
        if has(&projects, n.id) {
            continue;
        }
        let mut taken = now.others.clone();
        taken.extend(projects.iter().map(|p| p.key.clone()));
        projects.push(ProjectIn {
            id: n.id,
            name: n.name.clone(),
            key: pivot_key(&n.name, &taken),
            next: 1,
            exists: false,
        });
    }
    let tracks: HashSet<Uuid> = now.tracks.iter().copied().collect();
    let known: HashMap<Uuid, &TaskIn> = now.tasks.iter().map(|t| (t.id, t)).collect();
    let mut tasks = Vec::new();
    let mut seen = HashSet::new();
    for n in nodes {
        let is_track = n.kind == "story" && parents.contains(n.jira.as_str());
        if n.kind == "epic" || is_track || tracks.contains(&n.id) || has(&projects, n.id) {
            continue;
        }
        // Up the parent chain to an epic; else the Jira project.
        let mut project = rep.projects.get(n.project).map(|p| p.pivot_id);
        let mut up = n.parent.as_deref();
        let mut hops = 0;
        while let (Some(p), true) = (up.and_then(|j| by_jira.get(j)), hops < 8) {
            if p.kind == "epic" {
                project = Some(p.id);
                break;
            }
            up = p.parent.as_deref();
            hops += 1;
        }
        let Some(project) = project else { continue };
        let key = match known.get(&n.id) {
            Some(t) => t.key.clone(),
            None => {
                let num = n.key.rsplit('-').next().unwrap_or("0");
                let jp = rep
                    .projects
                    .get(n.project)
                    .map_or("", |p| p.pivot_key.as_str());
                format!("{jp}-{num}")
            }
        };
        seen.insert(n.id);
        tasks.push(TaskIn {
            id: n.id,
            project,
            key,
            jira: Some(n.key.clone()),
            created: String::new(),
        });
    }
    // Tasks the import doesn't touch (made here, or gone from Jira) stay put.
    tasks.extend(now.tasks.iter().filter(|t| !seen.contains(&t.id)).cloned());
    (projects, tasks)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn id(n: u128) -> Uuid {
        Uuid::from_u128(n)
    }

    #[test]
    fn keys_like_sql() {
        let t = |v: &[&str]| v.iter().map(|s| s.to_string()).collect::<Vec<_>>();
        assert_eq!(pivot_key("Guest checkout", &t(&[])), "GC");
        assert_eq!(pivot_key("Guest checkout", &t(&["GC"])), "GC2");
        assert_eq!(pivot_key("Pivot", &t(&[])), "PIVO");
        assert_eq!(pivot_key("a b c d e", &t(&[])), "ABCD");
        assert_eq!(pivot_key("", &t(&[])), "PX");
        assert_eq!(pivot_key("3d printer", &t(&[])), "PP");
        assert_eq!(pivot_key("x", &t(&[])), "PX");
    }

    #[test]
    fn renames_in_jira_order_and_keeps_numbers_unique() {
        let pay = ProjectIn {
            id: id(1),
            name: "Payments".into(),
            key: "PAY".into(),
            next: 3,
            exists: true,
        };
        let task = |n: u128, key: &str, jira: Option<&str>| TaskIn {
            id: id(n),
            project: id(1),
            key: key.into(),
            jira: jira.map(Into::into),
            created: String::new(),
        };
        let tasks = vec![
            task(10, "PAY-1", None),
            task(11, "PAY-3", None),
            task(12, "DIN-40", Some("DIN-40")),
            task(13, "DIN-7", Some("DIN-7")),
        ];
        let mut rep = Report::default();
        let p = plan(
            std::slice::from_ref(&pay),
            &tasks,
            &HashMap::new(),
            &[],
            &mut rep,
        );
        assert_eq!(
            p.renames,
            vec![(id(13), "PAY-4".into()), (id(12), "PAY-5".into())],
            "next is 3 but PAY-3 is taken"
        );
        assert_eq!(p.next, vec![(id(1), 6)]);
        assert_eq!(p.summary[0].renamed, 2);
        assert_eq!(p.summary[0].samples[0].from, "DIN-7");

        // Renamed on demand: everything moves, numbering starts over.
        let o = HashMap::from([(id(1), "cash".to_string())]);
        let p = plan(std::slice::from_ref(&pay), &tasks, &o, &[], &mut rep);
        assert_eq!(p.project_keys, vec![(id(1), "CASH".into())]);
        assert_eq!(
            p.renames.iter().map(|r| r.1.as_str()).collect::<Vec<_>>(),
            ["CASH-1", "CASH-2", "CASH-3", "CASH-4"]
        );
        assert_eq!(p.summary[0].was.as_deref(), Some("PAY"));

        // A taken or bad key is refused with a warning.
        let o = HashMap::from([(id(1), "OPS".to_string())]);
        let p = plan(
            std::slice::from_ref(&pay),
            &tasks,
            &o,
            &["OPS".into()],
            &mut rep,
        );
        assert!(p.project_keys.is_empty());
        let o = HashMap::from([(id(1), "1X".to_string())]);
        let p = plan(&[pay], &tasks, &o, &[], &mut rep);
        assert!(p.project_keys.is_empty());
        assert_eq!(rep.warning_count, 2);
    }

    #[test]
    fn already_keyed_is_left_alone() {
        let p = ProjectIn {
            id: id(1),
            name: "Payments".into(),
            key: "PAY".into(),
            next: 3,
            exists: true,
        };
        let t = TaskIn {
            id: id(2),
            project: id(1),
            key: "PAY-2".into(),
            jira: Some("DIN-9".into()),
            created: String::new(),
        };
        let mut rep = Report::default();
        let plan = plan(&[p], &[t], &HashMap::new(), &[], &mut rep);
        assert!(plan.renames.is_empty() && plan.next.is_empty());
    }
}
