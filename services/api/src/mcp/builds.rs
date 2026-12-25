//! The tool for builds a task waits for.
use super::*;
use crate::builds::{Ask, wait};

pub fn wait_for_build_tool() -> Value {
    tool(
        "wait_for_build",
        "Wait for a build",
        "Make a task wait for a GitHub Actions workflow: it stays blocked until a run passes. If the run fails, a task in Ready or Doing goes to Needs you with the job that failed, and comes back when it runs again. The files of a run that passes become the task's artifacts. Returns how the build stands. remove: true stops waiting.",
        json!({
            "task": task_arg(),
            "workflow": s("The workflow's file, such as release.yml, or the address of a workflow or of one run on GitHub"),
            "ref": s("Branch, tag or full commit hash it runs on; leave out for the address of a run. On a branch or tag, a run that ended before you call this doesn't count"),
            "repository": s("owner/repo; needed only if the project has several among its places, or none"),
            "remove": { "type": "boolean", "description": "Stop waiting for it" },
        }),
        &["task", "workflow"],
        false,
    )
}

pub async fn wait_for_build(app: &App, call: &Call, a: &Value) -> db::Result<Value> {
    let id = task_of(app, call, a).await?;
    let text = |k: &str| arg(a, k).unwrap_or("").to_owned();
    let ask = Ask {
        workflow: need(a, "workflow")?.to_owned(),
        on: text("ref"),
        repository: text("repository"),
    };
    if a["remove"] == true {
        let new = ask.read()?;
        pivot::forget_build(&app.db, call.ctx, id, &new).await?;
        return Ok(json!({ "ok": true }));
    }
    let mut b = wait(app, call.ctx, id, &ask).await?;
    if b["state"] == "unseen" {
        b["warning"] = json!(
            "Stephen can't see that workflow or run on GitHub. Check the names, and that its GitHub app has the repository and may read Actions (Settings, GitHub)."
        );
    }
    Ok(b)
}
