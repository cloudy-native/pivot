//! Resources: today, needs you, and each project's brief, rules and places.
use super::*;

pub fn templates() -> Vec<Value> {
    vec![
        json!({ "uriTemplate": "stephen://project/{key}/brief", "name": "project-brief", "title": "Project brief",
            "description": "What the project is, its stage, rules, places, milestones, tracks and next work", "mimeType": "application/json" }),
        json!({ "uriTemplate": "stephen://project/{key}/rules", "name": "project-rules", "title": "Project rules",
            "description": "Standing instructions every agent follows", "mimeType": "text/markdown" }),
        json!({ "uriTemplate": "stephen://project/{key}/places", "name": "project-places", "title": "Project places",
            "description": "Where the project's work lives", "mimeType": "application/json" }),
    ]
}

pub async fn resources_list(app: &App, call: &Call) -> db::Result<Value> {
    let mut list = vec![
        json!({ "uri": "stephen://today", "name": "today", "title": "Today", "mimeType": "application/json",
            "description": "Today's plan: Must and Stretch, with carry-over counts" }),
        json!({ "uri": "stephen://needs-you", "name": "needs-you", "title": "Needs you", "mimeType": "application/json",
            "description": "Steps waiting on the human, grouped by where they happen" }),
    ];
    let projects =
        pivot::project_list(&app.db, call.ctx, &["exploring", "building", "shipped"]).await?;
    for p in projects.as_array().into_iter().flatten() {
        let key = p["key"].as_str().unwrap_or("");
        list.push(json!({ "uri": format!("stephen://project/{key}/brief"), "name": format!("{key}-brief"),
            "title": format!("{} brief", p["name"].as_str().unwrap_or(key)), "mimeType": "application/json" }));
    }
    Ok(json!({ "resources": list }))
}

pub async fn resources_read(app: &App, call: &Call, params: &Value) -> db::Result<Value> {
    let uri = params["uri"].as_str().unwrap_or("");
    let (mime, text) = match uri {
        "stephen://today" => (
            "application/json",
            pivot::day_plan(&app.db, call.ctx, None).await?.to_string(),
        ),
        "stephen://needs-you" => {
            let h = pivot::home(&app.db, call.ctx, None).await?;
            ("application/json", h["needsYou"].to_string())
        }
        _ => {
            let rest = uri
                .strip_prefix("stephen://project/")
                .ok_or_else(|| Error::BadRequest(format!("unknown resource {uri}")))?;
            let (key, what) = rest
                .split_once('/')
                .ok_or_else(|| Error::BadRequest(format!("unknown resource {uri}")))?;
            let id = pivot::resolve_project(&app.db, call.ctx, key).await?;
            let b = pivot::brief(&app.db, call.ctx, id).await?;
            match what {
                "brief" => ("application/json", b.to_string()),
                "rules" => (
                    "text/markdown",
                    b["project"]["rules"].as_str().unwrap_or("").to_owned(),
                ),
                "places" => ("application/json", b["places"].to_string()),
                _ => return Err(Error::BadRequest(format!("unknown resource {uri}"))),
            }
        }
    };
    Ok(json!({ "contents": [{ "uri": uri, "mimeType": mime, "text": text }] }))
}
