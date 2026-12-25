//! Runs of GitHub Actions workflows: which one answers for a build that a
//! task waits for, how it stands, which job failed, and what it made.

use crate::{Error, Reader, Repo, Request, Result};
use serde::Deserialize;
use serde_json::Value;

/// What a build is a run of.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum On {
    /// A workflow, by its file, on a full commit hash.
    Commit { workflow: String, sha: String },
    /// The same on a branch or a tag.
    Ref { workflow: String, name: String },
    /// This run and no other.
    Run(u64),
}

#[derive(Debug, Clone, Deserialize)]
pub struct WorkflowRun {
    pub id: u64,
    /// Goes up when it is run again.
    pub run_attempt: u64,
    event: String,
    status: String,
    conclusion: Option<String>,
    updated_at: String,
    /// None once a fork is deleted.
    head_repository: Option<Repo>,
    repository: Repository,
}

#[derive(Debug, Clone, Deserialize)]
struct Repository {
    id: u64,
    full_name: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Outcome {
    Running,
    Passed,
    /// How it ended, in words that fit after the build's name.
    Failed(&'static str),
}

/// A file a run made. GitHub keeps it, and deletes it when it expires.
#[derive(Debug, Clone, Deserialize)]
pub struct Artifact {
    pub id: u64,
    pub name: String,
    #[serde(default)]
    pub expired: bool,
    pub expires_at: Option<String>,
}

/// Artifacts kept of one run.
const MAX_ARTIFACTS: usize = 10;

/// Events that only someone who may write to the repository sets off. Names of
/// jobs and artifacts can be made from what set off the run, such as the title
/// of an issue, which is anyone's.
const OURS: &[&str] = &[
    "push",
    "pull_request",
    "workflow_dispatch",
    "schedule",
    "release",
    "merge_group",
    "create",
];

impl WorkflowRun {
    /// Not from a fork: anyone can push to a fork of theirs.
    fn from_inside(&self) -> bool {
        self.head_repository
            .as_ref()
            .is_some_and(|h| h.id == self.repository.id)
    }

    /// Whether its names can be shown.
    fn ours(&self) -> bool {
        OURS.contains(&self.event.as_str())
    }

    /// Its repository as GitHub calls it now, `Owner/Repo`.
    pub fn repo(&self) -> &str {
        &self.repository.full_name
    }

    pub fn outcome(&self) -> Outcome {
        if self.status != "completed" {
            return Outcome::Running;
        }
        match self.conclusion.as_deref() {
            Some("success" | "neutral") => Outcome::Passed,
            Some("cancelled") => Outcome::Failed("was cancelled"),
            Some("timed_out") => Outcome::Failed("ran out of time"),
            Some("skipped") => Outcome::Failed("was skipped"),
            _ => Outcome::Failed("failed"),
        }
    }
}

/// The run that decides, of the latest ones, newest first. On a branch or tag
/// it has to have ended after `since`, or still be going: what ended before
/// someone began to wait isn't what they wait for. (Both are ISO times in UTC,
/// and compare as text.)
fn deciding(runs: Vec<WorkflowRun>, since: Option<&str>) -> Option<WorkflowRun> {
    runs.into_iter()
        .filter(|r| r.from_inside() && r.conclusion.as_deref() != Some("skipped"))
        .max_by_key(|r| r.id)
        .filter(|r| {
            r.outcome() == Outcome::Running
                || since.is_none_or(|s| r.updated_at.get(..19) >= s.get(..19))
        })
}

impl Reader {
    /// The run that decides a build, or None if there is none yet.
    pub async fn run_of(&self, repo: &str, on: &On, since: &str) -> Result<Option<WorkflowRun>> {
        #[derive(Deserialize)]
        struct Runs {
            workflow_runs: Vec<WorkflowRun>,
        }
        let (workflow, by, value, since) = match on {
            On::Run(id) => {
                let r: WorkflowRun = self
                    .read(Request::read(format!("/repos/{repo}/actions/runs/{id}"))?)
                    .await?;
                // One from a fork is as good as not there.
                return r.from_inside().then_some(Some(r)).ok_or(Error::NotFound);
            }
            On::Commit { workflow, sha } => (workflow, "head_sha", sha, None),
            On::Ref { workflow, name } => (workflow, "branch", name, Some(since)),
        };
        let path = format!("/repos/{repo}/actions/workflows/{workflow}/runs");
        let r: Runs = self
            .read(
                Request::read(path)?
                    .param(by, value)
                    // Forks can have a branch of the same name.
                    .param("per_page", 30),
            )
            .await?;
        Ok(deciding(r.workflow_runs, since))
    }

    /// The first job that failed in the run's latest attempt, by name.
    pub async fn failed_job(&self, repo: &str, run: &WorkflowRun) -> Result<Option<String>> {
        #[derive(Deserialize)]
        struct Job {
            name: String,
            conclusion: Option<String>,
        }
        #[derive(Deserialize)]
        struct Jobs {
            jobs: Vec<Job>,
        }
        if !run.ours() {
            return Ok(None);
        }
        let path = format!("/repos/{repo}/actions/runs/{}/jobs", run.id);
        let r: Jobs = self
            .read(
                Request::read(path)?
                    .param("filter", "latest")
                    .param("per_page", 100),
            )
            .await?;
        let bad = |j: &Job| matches!(j.conclusion.as_deref(), Some("failure" | "timed_out"));
        Ok(r.jobs
            .into_iter()
            .find(bad)
            .map(|j| j.name.chars().take(100).collect()))
    }

    /// What the run made that GitHub still has.
    pub async fn artifacts(&self, repo: &str, run: &WorkflowRun) -> Result<Vec<Artifact>> {
        #[derive(Deserialize)]
        struct Artifacts {
            artifacts: Vec<Artifact>,
        }
        if !run.ours() {
            return Ok(Vec::new());
        }
        let path = format!("/repos/{repo}/actions/runs/{}/artifacts", run.id);
        let r: Artifacts = self
            .read(Request::read(path)?.param("per_page", MAX_ARTIFACTS))
            .await?;
        Ok(r.artifacts.into_iter().filter(|a| !a.expired).collect())
    }
}

/// The repository (lower case) a `workflow_run` webhook is about, if it can
/// matter to a build: it began or ended, and it isn't a fork's.
pub fn ran(body: &Value) -> Option<String> {
    let id = |side: &str| body["workflow_run"][side]["id"].as_u64();
    let inside = id("head_repository").is_some() && id("head_repository") == id("repository");
    let at = matches!(body["action"].as_str(), Some("in_progress" | "completed"));
    let name = body["repository"]["full_name"].as_str()?;
    (at && inside).then(|| name.to_ascii_lowercase())
}

/// What an address on GitHub Actions names.
#[derive(Debug, PartialEq, Eq)]
pub enum Address {
    Workflow { repo: String, file: String },
    Run { repo: String, id: u64 },
}

/// `github.com/o/r/actions/runs/1` or `.../actions/workflows/ci.yml`; also the
/// file's own page. The repository in lower case.
pub fn parse_address(url: &str) -> Option<Address> {
    let rest = url
        .trim()
        .strip_prefix("https://")
        .or_else(|| url.trim().strip_prefix("http://"))
        .unwrap_or(url.trim())
        .strip_prefix("github.com/")?;
    let parts: Vec<&str> = rest.split(['?', '#']).next()?.split('/').collect();
    let repo = |o: &str, r: &str| format!("{o}/{r}").to_ascii_lowercase();
    match parts.as_slice() {
        [o, r, "actions", "runs", id, ..] => Some(Address::Run {
            repo: repo(o, r),
            id: id.parse().ok()?,
        }),
        [o, r, "actions", "workflows", file] | [o, r, "blob", _, ".github", "workflows", file] => {
            Some(Address::Workflow {
                repo: repo(o, r),
                file: workflow(file)?,
            })
        }
        _ => None,
    }
}

/// A workflow's file name, with or without its folder.
pub fn workflow(file: &str) -> Option<String> {
    let name = file.trim().trim_start_matches(".github/workflows/");
    let ok = name
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || b"-_.".contains(&b));
    (ok && name.len() <= 200 && (name.ends_with(".yml") || name.ends_with(".yaml")))
        .then(|| name.to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::fixtures;
    use serde_json::json;

    fn run(id: u64, status: &str, conclusion: Value) -> WorkflowRun {
        serde_json::from_value(fixtures::run(id, status, conclusion)).unwrap()
    }

    #[test]
    fn the_newest_run_decides() {
        let ok = |id| run(id, "completed", json!("success"));
        let id = |runs: Vec<WorkflowRun>, since| deciding(runs, since).map(|r| r.id);
        assert_eq!(id(vec![ok(1), ok(3), ok(2)], None), Some(3));
        assert_eq!(id(vec![], None), None);
        // The fixtures end at 10:00.
        let (before, after) = ("2026-12-23T09:59:59Z", "2026-12-23T10:00:01Z");
        assert_eq!(id(vec![ok(1)], Some(before)), Some(1));
        assert_eq!(id(vec![ok(1)], Some(after)), None);
        assert_eq!(id(vec![ok(1)], None), Some(1), "a commit's is never old");
        let going = run(2, "in_progress", Value::Null);
        assert_eq!(id(vec![going, ok(1)], Some(after)), Some(2));
        // Skipped ones and forks' don't count.
        let skipped = run(5, "completed", json!("skipped"));
        let mut fork = ok(6);
        fork.head_repository = Some(Repo { id: 2 });
        let mut gone = ok(7);
        gone.head_repository = None;
        assert_eq!(id(vec![gone, fork, skipped, ok(1)], None), Some(1));
    }

    #[test]
    fn how_it_ended() {
        let of = |c: Value| run(1, "completed", c).outcome();
        assert_eq!(of(json!("success")), Outcome::Passed);
        assert_eq!(of(json!("cancelled")), Outcome::Failed("was cancelled"));
        assert_eq!(of(json!("startup_failure")), Outcome::Failed("failed"));
        assert_eq!(run(1, "queued", Value::Null).outcome(), Outcome::Running);
    }

    #[test]
    fn addresses() {
        let run = |id| {
            Some(Address::Run {
                repo: "me/app".into(),
                id,
            })
        };
        let file = |f: &str| {
            Some(Address::Workflow {
                repo: "me/app".into(),
                file: f.into(),
            })
        };
        for (url, want) in [
            ("https://github.com/Me/App/actions/runs/12", run(12)),
            (
                "https://github.com/me/app/actions/runs/12/job/3?pr=4",
                run(12),
            ),
            ("github.com/me/app/actions/workflows/ci.yml", file("ci.yml")),
            (
                "https://github.com/me/app/blob/main/.github/workflows/a.yaml",
                file("a.yaml"),
            ),
            ("https://github.com/me/app/pull/12", None),
            ("https://evil.example/me/app/actions/runs/12", None),
            ("release.yml", None),
        ] {
            assert_eq!(parse_address(url), want, "{url}");
        }
        assert_eq!(
            workflow(".github/workflows/ci.yml").as_deref(),
            Some("ci.yml")
        );
        for no in ["", "ci", "../ci.yml", "a/b.yml", "c i.yml"] {
            assert_eq!(workflow(no), None, "{no}");
        }
    }

    #[test]
    fn webhooks_about_runs() {
        let hook = |action: &str, head: u64| {
            json!({ "action": action, "repository": { "full_name": "Me/App" },
                "workflow_run": { "head_repository": { "id": head }, "repository": { "id": 1 } } })
        };
        assert_eq!(ran(&hook("completed", 1)).as_deref(), Some("me/app"));
        assert_eq!(ran(&hook("in_progress", 1)).as_deref(), Some("me/app"));
        assert_eq!(ran(&hook("requested", 1)), None);
        assert_eq!(ran(&hook("completed", 2)), None, "a fork's");
        assert_eq!(ran(&json!({ "action": "completed" })), None);
    }
}
