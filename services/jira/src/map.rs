//! How a Jira issue becomes a Stephen issue. Pure functions, no I/O.
//!
//! Hierarchy (Stephen: epic > story > task/bug, orphans allowed):
//! - Epic level (hierarchyLevel >= 1, so Premium initiatives too) -> epic.
//! - Standard level: Bug -> bug; Story, Task and every other type -> story,
//!   so a Jira Task keeps its epic and its sub-tasks. The Jira type name is
//!   kept on the issue's external reference.
//! - Sub-task level -> task (bug if its type name says bug), under its parent.
//! - A parent link Stephen can't hold (a bug under an epic, a sub-task of a bug,
//!   an epic under an initiative) is dropped: the issue becomes an orphan and
//!   the import report says so.
//!
//! Statuses go by Jira status category: To Do -> ready, In Progress ->
//! doing (verify when the name says review, verify or test), Done -> done
//! (dropped when the name says won't do, cancelled, duplicate...). After the
//! import, Stephen turns epics into projects and stories into tracks or tasks
//! (`pivot_convert` in services/db/migrations/0005_pivot.sql).

use crate::adf;
use crate::model::{Comment, Field, Issue, IssueType, Sprint, Status, User};
use serde::{Deserialize, Serialize};
use serde_json::Value;

pub const SUMMARY_MAX: usize = 500;
pub const DESCRIPTION_MAX: usize = 100_000;
pub const COMMENT_MAX: usize = 20_000;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, PartialOrd, Ord)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Epic,
    Story,
    Task,
    Bug,
}

impl Kind {
    pub fn as_str(self) -> &'static str {
        match self {
            Kind::Epic => "epic",
            Kind::Story => "story",
            Kind::Task => "task",
            Kind::Bug => "bug",
        }
    }

    /// The parent type Stephen allows (same rule as migration 0002).
    pub fn parent(self) -> Option<Kind> {
        match self {
            Kind::Epic => None,
            Kind::Story => Some(Kind::Epic),
            Kind::Task | Kind::Bug => Some(Kind::Story),
        }
    }
}

pub fn kind(t: &IssueType) -> Kind {
    let bug = t.name.to_ascii_lowercase().contains("bug");
    let level = t.hierarchy_level.unwrap_or(if t.subtask {
        -1
    } else if t.name.eq_ignore_ascii_case("epic") {
        1
    } else {
        0
    });
    match level {
        l if l >= 1 => Kind::Epic,
        l if l < 0 || t.subtask => {
            if bug {
                Kind::Bug
            } else {
                Kind::Task
            }
        }
        _ if bug => Kind::Bug,
        _ => Kind::Story,
    }
}

pub fn status(s: &Status) -> &'static str {
    let cat = s
        .status_category
        .as_ref()
        .map(|c| c.key.as_str())
        .unwrap_or("");
    let n = s.name.to_ascii_lowercase();
    let dropped = [
        "won't",
        "wont",
        "cancel",
        "declined",
        "duplicate",
        "obsolete",
        "rejected",
    ]
    .iter()
    .any(|w| n.contains(w));
    match cat {
        "done" if dropped => "dropped",
        "done" => "done",
        "indeterminate" if n.contains("review") || n.contains("verify") || n.contains("test") => {
            "verify"
        }
        "indeterminate" => "doing",
        "new" => "ready",
        // No category: guess from the name.
        _ => {
            if dropped {
                "dropped"
            } else if n.contains("done") || n.contains("closed") || n.contains("resolved") {
                "done"
            } else if n.contains("review") {
                "verify"
            } else if n.contains("progress") {
                "doing"
            } else {
                "ready"
            }
        }
    }
}

pub fn priority(name: Option<&str>) -> &'static str {
    match name.unwrap_or("").to_ascii_lowercase().as_str() {
        "highest" | "blocker" | "critical" | "urgent" | "p0" => "highest",
        "high" | "major" | "p1" => "high",
        "low" | "minor" | "p3" => "low",
        "lowest" | "trivial" | "p4" => "lowest",
        _ => "medium",
    }
}

/// Custom field ids differ per site; find them by schema.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
pub struct FieldIds {
    pub sprint: Option<String>,
    /// "Story point estimate" (team-managed) and/or "Story Points".
    pub points: Vec<String>,
}

impl FieldIds {
    pub fn from_fields(fields: &[Field]) -> Self {
        let custom = |f: &Field| {
            f.schema
                .as_ref()
                .and_then(|s| s.custom.clone())
                .unwrap_or_default()
        };
        let sprint = fields
            .iter()
            .find(|f| custom(f) == "com.pyxis.greenhopper.jira:gh-sprint")
            .map(|f| f.id.clone());
        let mut points: Vec<&Field> = fields
            .iter()
            .filter(|f| {
                custom(f) == "com.pyxis.greenhopper.jira:jsw-story-points"
                    || f.name.eq_ignore_ascii_case("story point estimate")
                    || f.name.eq_ignore_ascii_case("story points")
            })
            .collect();
        points.sort_by_key(|f| !f.name.eq_ignore_ascii_case("story point estimate"));
        let mut ids: Vec<String> = points.into_iter().map(|f| f.id.clone()).collect();
        ids.dedup();
        Self {
            sprint,
            points: ids,
        }
    }

    /// The `fields` list for the search.
    pub fn search_fields(&self) -> Vec<String> {
        let mut f: Vec<String> = [
            "summary",
            "description",
            "issuetype",
            "status",
            "priority",
            "assignee",
            "reporter",
            "labels",
            "parent",
            "created",
            "updated",
            "comment",
            "attachment",
            "issuelinks",
        ]
        .map(String::from)
        .to_vec();
        f.extend(self.sprint.clone());
        f.extend(self.points.iter().cloned());
        f
    }
}

/// A Jira issue, mapped. Users are still Jira users (the importer resolves
/// them to members).
#[derive(Debug, Clone)]
pub struct Mapped {
    pub jira_id: String,
    pub key: String,
    pub url: String,
    pub kind: Kind,
    pub jira_type: String,
    pub summary: String,
    pub description: String,
    pub status: &'static str,
    pub jira_status: String,
    pub priority: &'static str,
    pub jira_priority: String,
    pub assignee: Option<User>,
    pub reporter: Option<User>,
    pub labels: Vec<String>,
    pub points: Option<f64>,
    /// The sprint the issue is in now (active, else next future, else last closed).
    pub sprint: Option<Sprint>,
    /// Every sprint the issue was ever in.
    pub sprints: Vec<Sprint>,
    /// Jira id of the parent, when Stephen can keep the link.
    pub parent: Option<String>,
    /// Jira had a parent Stephen's hierarchy can't hold (see `warnings`).
    pub parent_dropped: bool,
    pub created: Option<String>,
    pub updated: Option<String>,
    pub attachments: usize,
    /// (kind, Jira id of the other issue), outward links only (each link is on both issues).
    pub links: Vec<(String, String)>,
    pub comments: Vec<Comment>,
    /// Comments on the issue in total (may exceed `comments`, the inline page).
    pub comments_total: u64,
    pub warnings: Vec<String>,
}

pub fn map_issue(issue: &Issue, ids: &FieldIds, site: &str) -> Mapped {
    let f = &issue.fields;
    let mut warnings = Vec::new();
    let itype = f.issuetype.clone().unwrap_or_default();
    let kind = kind(&itype);

    let (summary, cut) = clip(f.summary.as_deref().unwrap_or("").trim(), SUMMARY_MAX);
    if cut {
        warnings.push(format!(
            "{}: summary cut to {SUMMARY_MAX} characters",
            issue.key
        ));
    }
    let summary = if summary.is_empty() {
        format!("(no summary: {})", issue.key)
    } else {
        summary
    };
    let (description, cut) = clip(
        &f.description
            .as_ref()
            .map(adf::to_markdown)
            .unwrap_or_default(),
        DESCRIPTION_MAX,
    );
    if cut {
        warnings.push(format!(
            "{}: description cut to {DESCRIPTION_MAX} characters",
            issue.key
        ));
    }

    let mut parent_dropped = false;
    let parent = f.parent.as_ref().and_then(|p| {
        let ptype = p.fields.as_ref().and_then(|pf| pf.issuetype.as_ref());
        let pkind = ptype.map(self::kind);
        if pkind.is_some() && pkind == kind.parent() {
            Some(p.id.clone())
        } else {
            parent_dropped = true;
            warnings.push(format!(
                "{}: parent {} dropped (a Stephen {} can't sit under {})",
                issue.key,
                p.key.as_deref().unwrap_or(&p.id),
                kind.as_str(),
                match pkind {
                    Some(k) => format!("a {}", k.as_str()),
                    None => "anything".into(),
                }
            ));
            None
        }
    });

    let sprints: Vec<Sprint> = ids
        .sprint
        .as_ref()
        .and_then(|id| f.extra.get(id))
        .and_then(Value::as_array)
        .map(|a| {
            a.iter()
                .filter_map(|v| serde_json::from_value::<Sprint>(v.clone()).ok())
                .collect()
        })
        .unwrap_or_default();
    let sprint = current_sprint(&sprints);

    let points = ids
        .points
        .iter()
        .find_map(|id| f.extra.get(id).and_then(Value::as_f64))
        .filter(|p| (0.0..=1000.0).contains(p));

    let comments = f.comment.clone().unwrap_or_default();
    let comments_total = comments.total.unwrap_or(comments.comments.len() as u64);

    Mapped {
        jira_id: issue.id.clone(),
        key: issue.key.clone(),
        url: format!("{site}/browse/{}", issue.key),
        kind,
        jira_type: itype.name,
        summary,
        description,
        status: f.status.as_ref().map(status).unwrap_or("ready"),
        jira_status: f
            .status
            .as_ref()
            .map(|s| s.name.clone())
            .unwrap_or_default(),
        priority: priority(f.priority.as_ref().map(|p| p.name.as_str())),
        jira_priority: f
            .priority
            .as_ref()
            .map(|p| p.name.clone())
            .unwrap_or_else(|| "(none)".into()),
        assignee: f.assignee.clone(),
        reporter: f.reporter.clone(),
        labels: f
            .labels
            .iter()
            .filter(|l| !l.is_empty())
            .take(50)
            .cloned()
            .collect(),
        points,
        sprint,
        sprints,
        parent,
        parent_dropped,
        created: f.created.as_deref().map(timestamp),
        updated: f.updated.as_deref().map(timestamp),
        attachments: f.attachment.len(),
        links: f
            .issuelinks
            .iter()
            .filter_map(|l| {
                let to = l.outward_issue.as_ref()?;
                let kind = l
                    .kind
                    .outward
                    .clone()
                    .unwrap_or_else(|| l.kind.name.clone());
                Some((clip(&kind, 100).0, to.id.clone()))
            })
            .collect(),
        comments: comments.comments,
        comments_total,
        warnings,
    }
}

fn current_sprint(sprints: &[Sprint]) -> Option<Sprint> {
    let by = |state: &'static str| sprints.iter().filter(move |s| s.state == state);
    by("active")
        .max_by_key(|s| s.id)
        .or_else(|| by("future").min_by_key(|s| s.id))
        .or_else(|| by("closed").max_by_key(|s| s.id))
        .cloned()
}

/// Comment body as Markdown, clipped; never empty (Stephen requires a body).
pub fn comment_body(c: &Comment) -> String {
    let md = c.body.as_ref().map(adf::to_markdown).unwrap_or_default();
    let (md, _) = clip(&md, COMMENT_MAX);
    if md.trim().is_empty() {
        "(empty comment)".into()
    } else {
        md
    }
}

/// Jira writes `2024-01-15T10:00:00.000+0000`; make the offset `+00:00`.
pub fn timestamp(s: &str) -> String {
    let b = s.as_bytes();
    let n = b.len();
    if n > 5 && (b[n - 5] == b'+' || b[n - 5] == b'-') && b[n - 4..].iter().all(u8::is_ascii_digit)
    {
        format!("{}:{}", &s[..n - 2], &s[n - 2..])
    } else {
        s.to_owned()
    }
}

/// At most `max` characters (not bytes); true if cut.
pub fn clip(s: &str, max: usize) -> (String, bool) {
    match s.char_indices().nth(max) {
        Some((i, _)) => (s[..i].to_owned(), true),
        None => (s.to_owned(), false),
    }
}

pub fn display_name(u: &User) -> String {
    u.display_name
        .clone()
        .filter(|n| !n.trim().is_empty())
        .unwrap_or_else(|| "Jira user".into())
}

pub fn initials(name: &str) -> String {
    let i: String = name
        .split_whitespace()
        .filter_map(|w| w.chars().next())
        .take(2)
        .collect();
    if i.is_empty() {
        "?".into()
    } else {
        i.to_uppercase()
    }
}

/// A stable avatar color per Jira account.
pub fn color(account_id: &str) -> &'static str {
    const C: [&str; 8] = [
        "#e8590c", "#2f9e44", "#1971c2", "#9c36b5", "#c2255c", "#0c8599", "#f08c00", "#5f3dc4",
    ];
    let h = account_id
        .bytes()
        .fold(0u32, |h, b| h.wrapping_mul(31).wrapping_add(b as u32));
    C[h as usize % C.len()]
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::StatusCategory;

    fn t(name: &str, level: i32) -> IssueType {
        IssueType {
            name: name.into(),
            subtask: level < 0,
            hierarchy_level: Some(level),
        }
    }

    #[test]
    fn types_follow_pivot_hierarchy() {
        assert_eq!(kind(&t("Epic", 1)), Kind::Epic);
        assert_eq!(kind(&t("Initiative", 2)), Kind::Epic);
        assert_eq!(kind(&t("Story", 0)), Kind::Story);
        assert_eq!(kind(&t("Task", 0)), Kind::Story);
        assert_eq!(kind(&t("Improvement", 0)), Kind::Story);
        assert_eq!(kind(&t("Bug", 0)), Kind::Bug);
        assert_eq!(kind(&t("Sub-task", -1)), Kind::Task);
        assert_eq!(kind(&t("Sub-bug", -1)), Kind::Bug);
        // No hierarchyLevel (older payloads).
        let mut e = t("Epic", 0);
        e.hierarchy_level = None;
        assert_eq!(kind(&e), Kind::Epic);
    }

    #[test]
    fn statuses_by_category() {
        let s = |name: &str, cat: &str| Status {
            name: name.into(),
            status_category: Some(StatusCategory { key: cat.into() }),
        };
        assert_eq!(status(&s("Backlog", "new")), "ready");
        assert_eq!(status(&s("Doing", "indeterminate")), "doing");
        assert_eq!(status(&s("Code Review", "indeterminate")), "verify");
        assert_eq!(status(&s("Won't Do", "done")), "dropped");
        assert_eq!(status(&s("Done", "done")), "done");
        assert_eq!(priority(Some("Blocker")), "highest");
        assert_eq!(priority(None), "medium");
    }

    #[test]
    fn timestamps_and_clipping() {
        assert_eq!(
            timestamp("2024-01-15T10:00:00.000+0000"),
            "2024-01-15T10:00:00.000+00:00"
        );
        assert_eq!(
            timestamp("2024-01-15T10:00:00.000-0530"),
            "2024-01-15T10:00:00.000-05:30"
        );
        assert_eq!(timestamp("2024-01-15T10:00:00Z"), "2024-01-15T10:00:00Z");
        assert_eq!(clip("héllo", 2), ("hé".into(), true));
        assert_eq!(clip("hi", 2), ("hi".into(), false));
    }
}
