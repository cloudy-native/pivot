//! The import report: the dry-run preview and the real run's result have the
//! same shape (counts, how Jira values map, warnings).

use jira::map::Mapped;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};
use uuid::Uuid;

const MAX_WARNINGS: usize = 200;

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Mapping {
    pub to: String,
    pub count: u64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ProjectPlan {
    pub jira_id: String,
    pub jira_key: String,
    pub name: String,
    /// Key the Stephen project has (or will get).
    pub pivot_key: String,
    pub pivot_id: Uuid,
    /// The Stephen project already exists from an earlier import.
    pub existing: bool,
    pub issues: u64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct UserPlan {
    pub name: String,
    /// Matched to an existing member by email; otherwise a placeholder member.
    pub matched: bool,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(default, rename_all = "camelCase")]
pub struct Removed {
    pub projects: u64,
    pub tracks: u64,
    pub tasks: u64,
    pub comments: u64,
    /// Tasks made in Stephen inside the imported projects: they go too.
    pub made_here: u64,
}

/// One task's new key, as an example: `from` becomes `<key>-<number>`.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RekeySample {
    pub from: String,
    pub number: i64,
}

/// Re-keying, per project: its key, and how many tasks take it.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RekeyProject {
    pub id: Uuid,
    pub name: String,
    pub key: String,
    /// The key before a rename on demand.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub was: Option<String>,
    /// The import creates this project (an epic, or a first import).
    pub new: bool,
    pub tasks: u64,
    pub renamed: u64,
    pub samples: Vec<RekeySample>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Report {
    pub projects: Vec<ProjectPlan>,
    pub issues: u64,
    /// Stephen type -> count.
    pub kinds: BTreeMap<String, u64>,
    pub comments: u64,
    /// Not imported; counted so nothing goes missing silently.
    pub attachments: u64,
    /// Outward links seen / links created (real run, after the last page).
    pub links: u64,
    pub links_created: u64,
    pub sprints: u64,
    #[serde(default, skip_serializing_if = "BTreeSet::is_empty")]
    pub sprint_keys: BTreeSet<String>,
    /// Jira type / status / priority name -> Stephen value and count.
    pub types: BTreeMap<String, Mapping>,
    pub statuses: BTreeMap<String, Mapping>,
    pub priorities: BTreeMap<String, Mapping>,
    /// Jira account id -> plan.
    pub users: BTreeMap<String, UserPlan>,
    /// Parent links kept / dropped because Stephen's hierarchy can't hold them.
    pub parents_kept: u64,
    pub parents_dropped: u64,
    /// Parents not found among the imported issues (other projects).
    pub parents_missing: u64,
    /// Start fresh: what is (or, in a preview, would be) deleted first.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub removed: Option<Removed>,
    /// Re-keying: what is (or, in a preview, would be) renamed.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rekey: Option<Vec<RekeyProject>>,
    pub warnings: Vec<String>,
    pub warning_count: u64,
    pub pages: u64,
}

impl Report {
    pub fn warn(&mut self, w: impl Into<String>) {
        self.warning_count += 1;
        if self.warnings.len() < MAX_WARNINGS {
            self.warnings.push(w.into());
        }
    }

    pub fn sprint(&mut self, key: String) {
        self.sprint_keys.insert(key);
        self.sprints = self.sprint_keys.len() as u64;
    }

    pub fn issue(&mut self, m: &Mapped, project: usize) {
        self.issues += 1;
        if let Some(p) = self.projects.get_mut(project) {
            p.issues += 1;
        }
        *self.kinds.entry(m.kind.as_str().into()).or_default() += 1;
        self.comments += m.comments_total;
        self.attachments += m.attachments as u64;
        self.links += m.links.len() as u64;
        let bump = |map: &mut BTreeMap<String, Mapping>, from: &str, to: &str| {
            let e = map
                .entry(if from.is_empty() {
                    "(none)".into()
                } else {
                    from.into()
                })
                .or_default();
            e.to = to.into();
            e.count += 1;
        };
        bump(&mut self.types, &m.jira_type, m.kind.as_str());
        bump(&mut self.statuses, &m.jira_status, m.status);
        bump(&mut self.priorities, &m.jira_priority, m.priority);
        if m.parent.is_some() {
            self.parents_kept += 1;
        }
        if m.parent_dropped {
            self.parents_dropped += 1;
        }
        for w in &m.warnings {
            self.warn(w.clone());
        }
    }
}
