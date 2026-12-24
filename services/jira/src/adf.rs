//! Atlassian Document Format (Jira v3 rich text) to Markdown, which is what
//! Stephen stores in descriptions and comments. Unknown nodes keep their text.

use serde_json::Value;

/// Markdown for an ADF document (or a plain string, as older APIs return).
pub fn to_markdown(doc: &Value) -> String {
    match doc {
        Value::Null => String::new(),
        Value::String(s) => s.trim().to_owned(),
        v => blocks(children(v), "\n\n").trim().to_owned(),
    }
}

fn children(n: &Value) -> &[Value] {
    n["content"].as_array().map(Vec::as_slice).unwrap_or(&[])
}

fn attr<'a>(n: &'a Value, k: &str) -> &'a Value {
    &n["attrs"][k]
}

fn blocks(nodes: &[Value], sep: &str) -> String {
    nodes
        .iter()
        .map(block)
        .filter(|s| !s.is_empty())
        .collect::<Vec<_>>()
        .join(sep)
}

fn block(n: &Value) -> String {
    match n["type"].as_str().unwrap_or("") {
        "paragraph" => inline(children(n)),
        "heading" => {
            let level = attr(n, "level").as_u64().unwrap_or(1).clamp(1, 6) as usize;
            format!("{} {}", "#".repeat(level), inline(children(n)))
        }
        "bulletList" => list(n, None),
        "orderedList" => list(n, Some(attr(n, "order").as_u64().unwrap_or(1))),
        "taskList" | "decisionList" => list(n, None),
        "codeBlock" => {
            let lang = attr(n, "language").as_str().unwrap_or("");
            let code: String = children(n)
                .iter()
                .map(|t| t["text"].as_str().unwrap_or(""))
                .collect();
            format!("```{lang}\n{code}\n```")
        }
        "blockquote" => quote(&blocks(children(n), "\n\n")),
        "panel" => {
            let kind = attr(n, "panelType").as_str().unwrap_or("info");
            let mut label = kind.to_owned();
            label[..1].make_ascii_uppercase();
            quote(&format!("**{label}:** {}", blocks(children(n), "\n\n")))
        }
        "rule" => "---".into(),
        "expand" | "nestedExpand" => {
            let body = blocks(children(n), "\n\n");
            match attr(n, "title").as_str().filter(|t| !t.is_empty()) {
                Some(t) => format!("**{t}**\n\n{body}"),
                None => body,
            }
        }
        "table" => table(n),
        "mediaSingle" | "mediaGroup" | "media" => "_[attachment not imported]_".into(),
        "blockCard" | "embedCard" => attr(n, "url").as_str().unwrap_or("").to_owned(),
        // Inline content at block level (lenient), or an unknown container.
        "text" | "hardBreak" | "mention" | "emoji" | "inlineCard" | "status" | "date" => {
            inline(std::slice::from_ref(n))
        }
        _ => blocks(children(n), "\n\n"),
    }
}

fn quote(s: &str) -> String {
    s.lines()
        .map(|l| {
            if l.is_empty() {
                ">".to_owned()
            } else {
                format!("> {l}")
            }
        })
        .collect::<Vec<_>>()
        .join("\n")
}

fn list(n: &Value, start: Option<u64>) -> String {
    children(n)
        .iter()
        .enumerate()
        .map(|(i, item)| {
            let marker = match (start, item["type"].as_str()) {
                (Some(s), _) => format!("{}. ", s + i as u64),
                (None, Some("taskItem")) => {
                    if attr(item, "state").as_str() == Some("DONE") {
                        "- [x] ".to_owned()
                    } else {
                        "- [ ] ".to_owned()
                    }
                }
                _ => "- ".to_owned(),
            };
            // Task and decision items hold inline content directly.
            let body = if matches!(item["type"].as_str(), Some("taskItem" | "decisionItem")) {
                inline(children(item))
            } else {
                blocks(children(item), "\n")
            };
            let pad = " ".repeat(marker.len());
            let mut lines = body.lines();
            let mut out = format!("{marker}{}", lines.next().unwrap_or(""));
            for l in lines {
                out.push('\n');
                if !l.is_empty() {
                    out.push_str(&pad);
                    out.push_str(l);
                }
            }
            out
        })
        .collect::<Vec<_>>()
        .join("\n")
}

fn table(n: &Value) -> String {
    let rows: Vec<Vec<String>> = children(n)
        .iter()
        .map(|row| {
            children(row)
                .iter()
                .map(|cell| {
                    blocks(children(cell), " ")
                        .replace('\n', "<br>")
                        .replace('|', "\\|")
                })
                .collect()
        })
        .collect();
    let width = rows.iter().map(Vec::len).max().unwrap_or(0);
    if width == 0 {
        return String::new();
    }
    let line = |r: &[String]| {
        let mut cells: Vec<&str> = r.iter().map(String::as_str).collect();
        cells.resize(width, "");
        format!("| {} |", cells.join(" | "))
    };
    let mut out = vec![line(&rows[0]), format!("|{}", " --- |".repeat(width))];
    out.extend(rows[1..].iter().map(|r| line(r)));
    out.join("\n")
}

fn inline(nodes: &[Value]) -> String {
    let mut out = String::new();
    for n in nodes {
        match n["type"].as_str().unwrap_or("") {
            "text" => out.push_str(&marked(n)),
            "hardBreak" => out.push('\n'),
            "mention" => {
                let t = attr(n, "text").as_str().unwrap_or("someone");
                if !t.starts_with('@') {
                    out.push('@');
                }
                out.push_str(t);
            }
            "emoji" => out.push_str(
                attr(n, "text")
                    .as_str()
                    .or(attr(n, "shortName").as_str())
                    .unwrap_or(""),
            ),
            "inlineCard" => {
                if let Some(u) = attr(n, "url").as_str() {
                    out.push_str(&format!("<{u}>"));
                }
            }
            "status" => out.push_str(&format!("`{}`", attr(n, "text").as_str().unwrap_or(""))),
            "date" => out.push_str(&date(attr(n, "timestamp"))),
            _ => out.push_str(&inline(children(n))),
        }
    }
    out
}

fn marked(n: &Value) -> String {
    let mut t = n["text"].as_str().unwrap_or("").to_owned();
    let marks = n["marks"].as_array().map(Vec::as_slice).unwrap_or(&[]);
    // Code first (innermost); a link wraps everything.
    let has = |k: &str| marks.iter().any(|m| m["type"] == k);
    if t.trim().is_empty() {
        return t;
    }
    if has("code") {
        t = format!("`{t}`");
    }
    if has("em") {
        t = format!("_{t}_");
    }
    if has("strong") {
        t = format!("**{t}**");
    }
    if has("strike") {
        t = format!("~~{t}~~");
    }
    if let Some(href) = marks
        .iter()
        .find(|m| m["type"] == "link")
        .and_then(|m| m["attrs"]["href"].as_str())
    {
        t = format!("[{t}]({href})");
    }
    t
}

/// ADF dates are epoch milliseconds (as a string). Render YYYY-MM-DD.
fn date(v: &Value) -> String {
    let ms = v
        .as_str()
        .and_then(|s| s.parse::<i64>().ok())
        .or_else(|| v.as_i64());
    let Some(ms) = ms else {
        return String::new();
    };
    let days = ms.div_euclid(86_400_000);
    // Civil-from-days (Howard Hinnant).
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + if m <= 2 { 1 } else { 0 };
    format!("{y:04}-{m:02}-{d:02}")
}

#[cfg(test)]
mod tests {
    use super::to_markdown;
    use serde_json::json;

    #[test]
    fn converts_common_nodes() {
        let doc = json!({"type": "doc", "version": 1, "content": [
            {"type": "heading", "attrs": {"level": 2}, "content": [{"type": "text", "text": "Goal"}]},
            {"type": "paragraph", "content": [
                {"type": "text", "text": "Ship "},
                {"type": "text", "text": "guest checkout", "marks": [{"type": "strong"}]},
                {"type": "text", "text": " with "},
                {"type": "mention", "attrs": {"id": "a1", "text": "@Alice Ng"}},
                {"type": "hardBreak"},
                {"type": "text", "text": "docs", "marks": [{"type": "link", "attrs": {"href": "https://ex.com"}}]},
                {"type": "text", "text": " by "},
                {"type": "date", "attrs": {"timestamp": "1767225600000"}}
            ]},
            {"type": "bulletList", "content": [
                {"type": "listItem", "content": [
                    {"type": "paragraph", "content": [{"type": "text", "text": "one"}]},
                    {"type": "orderedList", "attrs": {"order": 1}, "content": [
                        {"type": "listItem", "content": [{"type": "paragraph", "content": [{"type": "text", "text": "nested"}]}]}
                    ]}
                ]},
                {"type": "listItem", "content": [{"type": "paragraph", "content": [{"type": "text", "text": "x()", "marks": [{"type": "code"}]}]}]}
            ]},
            {"type": "codeBlock", "attrs": {"language": "rust"}, "content": [{"type": "text", "text": "fn main() {}"}]},
            {"type": "panel", "attrs": {"panelType": "warning"}, "content": [{"type": "paragraph", "content": [{"type": "text", "text": "Careful"}]}]},
            {"type": "table", "content": [
                {"type": "tableRow", "content": [
                    {"type": "tableHeader", "content": [{"type": "paragraph", "content": [{"type": "text", "text": "A"}]}]},
                    {"type": "tableHeader", "content": [{"type": "paragraph", "content": [{"type": "text", "text": "B|C"}]}]}
                ]},
                {"type": "tableRow", "content": [
                    {"type": "tableCell", "content": [{"type": "paragraph", "content": [{"type": "text", "text": "1"}]}]}
                ]}
            ]},
            {"type": "taskList", "content": [
                {"type": "taskItem", "attrs": {"state": "DONE"}, "content": [{"type": "text", "text": "done"}]}
            ]},
            {"type": "mediaSingle", "content": [{"type": "media", "attrs": {"id": "m"}}]},
            {"type": "rule"}
        ]});
        assert_eq!(
            to_markdown(&doc),
            "## Goal\n\n\
             Ship **guest checkout** with @Alice Ng\n[docs](https://ex.com) by 2026-01-01\n\n\
             - one\n  1. nested\n- `x()`\n\n\
             ```rust\nfn main() {}\n```\n\n\
             > **Warning:** Careful\n\n\
             | A | B\\|C |\n| --- | --- |\n| 1 |  |\n\n\
             - [x] done\n\n\
             _[attachment not imported]_\n\n\
             ---"
        );
    }

    #[test]
    fn empty_and_plain() {
        assert_eq!(to_markdown(&json!(null)), "");
        assert_eq!(to_markdown(&json!(" plain ")), "plain");
        assert_eq!(to_markdown(&json!({"type": "doc", "content": []})), "");
    }
}
