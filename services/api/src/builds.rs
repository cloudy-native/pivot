//! Builds a task waits for: what a person or an agent asks for, put in the
//! terms of `db::pivot::NewBuild`, and a first look at GitHub.
use super::*;
use ::github::builds::{Address, parse_address, workflow};
use db::pivot::{self, NewBuild};

pub fn routes() -> Router<App> {
    Router::new()
        .route("/api/issues/{id}/builds", post(add))
        .route(
            "/api/issues/{id}/builds/{build}",
            axum::routing::delete(remove),
        )
}

#[derive(Deserialize, Default)]
#[serde(deny_unknown_fields)]
pub struct Ask {
    /// The workflow's file (`release.yml`), or the address of a workflow or a run on GitHub.
    #[serde(default)]
    pub workflow: String,
    /// A branch, a tag or a full commit hash. Not for a run.
    #[serde(default, rename = "ref")]
    pub on: String,
    /// `owner/repo`, if the project has more than one.
    #[serde(default)]
    pub repository: String,
}

fn bad(m: &str) -> Error {
    Error::BadRequest(m.into())
}

impl Ask {
    pub fn read(&self) -> Result<NewBuild, Error> {
        let named = match self.repository.trim() {
            "" => None,
            r => {
                let at = pivot::normalize_remote(r);
                let name = at.strip_prefix("github.com/").unwrap_or(&at);
                let part = |s: &str| {
                    !s.is_empty()
                        && s.bytes()
                            .all(|b| b.is_ascii_alphanumeric() || b"-_.".contains(&b))
                };
                if name.split('/').count() != 2 || !name.split('/').all(part) {
                    return Err(bad("repository is owner/repo"));
                }
                Some(name.to_ascii_lowercase())
            }
        };
        let (repo, file) = match parse_address(&self.workflow) {
            Some(Address::Run { repo, id }) => {
                return Ok(NewBuild {
                    repo: Some(repo),
                    workflow: String::new(),
                    kind: "run",
                    target: id.to_string(),
                });
            }
            Some(Address::Workflow { repo, file }) => (Some(repo), file),
            None => (
                named,
                workflow(&self.workflow).ok_or_else(|| {
                    bad("workflow is a file such as release.yml, or the address of a workflow or a run on GitHub")
                })?,
            ),
        };
        let (kind, target) = on(self.on.trim())?;
        Ok(NewBuild {
            repo,
            workflow: file,
            kind,
            target,
        })
    }
}

/// A commit, or a branch or tag.
fn on(said: &str) -> Result<(&'static str, String), Error> {
    let hex = said.bytes().all(|b| b.is_ascii_hexdigit());
    if hex && said.len() == 40 {
        return Ok(("commit", said.to_ascii_lowercase()));
    }
    if hex && said.len() >= 7 && said.bytes().any(|b| b.is_ascii_digit()) {
        return Err(bad(
            "give the whole commit hash, 40 characters (a branch of that name is refs/heads/...)",
        ));
    }
    let name = said
        .strip_prefix("refs/heads/")
        .or_else(|| said.strip_prefix("refs/tags/"))
        .unwrap_or(said);
    if name.is_empty() {
        return Err(bad("say which branch, tag or commit it runs on"));
    }
    if name.len() > 250 || name.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return Err(bad("that isn't the name of a branch or a tag"));
    }
    Ok(("ref", name.to_owned()))
}

/// Make a task wait for a build, and say how it stands on GitHub now if that comes quickly.
pub async fn wait(app: &App, ctx: repo::Ctx, issue: Uuid, ask: &Ask) -> Result<Value, Error> {
    let made = pivot::add_build(&app.db, ctx, issue, &ask.read()?).await?;
    let Some(id) = made["id"].as_str().and_then(|s| s.parse().ok()) else {
        return Ok(made);
    };
    github::look_now(app, ctx.ws).await;
    pivot::build(&app.db, ctx, issue, id).await
}

async fn add(
    State(app): State<App>,
    Caller(ctx): Caller,
    Path(id): Path<Uuid>,
    Json(ask): Json<Ask>,
) -> ApiResult<(StatusCode, Json<Value>)> {
    Ok((StatusCode::CREATED, Json(wait(&app, ctx, id, &ask).await?)))
}

async fn remove(
    State(app): State<App>,
    Caller(ctx): Caller,
    Path((id, build)): Path<(Uuid, Uuid)>,
) -> ApiResult<StatusCode> {
    pivot::remove_build(&app.db, ctx, id, build).await?;
    Ok(StatusCode::NO_CONTENT)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn what_was_asked_for() {
        let read = |workflow: &str, on: &str, repository: &str| {
            let ask = Ask {
                workflow: workflow.into(),
                on: on.into(),
                repository: repository.into(),
            };
            ask.read()
                .ok()
                .map(|b| (b.repo.unwrap_or_default(), b.workflow, b.kind, b.target))
        };
        let want = |r: &str, w: &str, k: &'static str, t: &str| {
            Some((r.to_owned(), w.to_owned(), k, t.to_owned()))
        };
        let sha = "A".repeat(40);
        assert_eq!(
            read("release.yml", "v1.0.0", ""),
            want("", "release.yml", "ref", "v1.0.0")
        );
        assert_eq!(
            read("ci.yml", &sha, "https://github.com/Me/App.git"),
            want("me/app", "ci.yml", "commit", &"a".repeat(40))
        );
        assert_eq!(
            read(
                "https://github.com/Me/App/actions/workflows/ci.yml",
                "refs/heads/feat/x",
                "you/other"
            ),
            want("me/app", "ci.yml", "ref", "feat/x")
        );
        assert_eq!(
            read("https://github.com/me/app/actions/runs/7", "", ""),
            want("me/app", "", "run", "7")
        );
        for (w, r, repo) in [
            ("release", "main", ""),
            ("ci.yml", "", ""),
            ("ci.yml", "1a2b3c4", ""),
            ("ci.yml", "a b", ""),
            ("ci.yml", "main", "me"),
            ("ci.yml", "main", "me/app/pulls"),
            ("ci.yml", "main", "me/a?b"),
        ] {
            assert_eq!(read(w, r, repo), None, "{w} {r} {repo}");
        }
    }
}
