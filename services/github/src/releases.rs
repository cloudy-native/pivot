//! Releases, and which milestone one is the release of.

use crate::{Reader, Request, Result};
use serde::Deserialize;
use serde_json::Value;

#[derive(Debug, Clone, Deserialize)]
pub struct Release {
    pub tag_name: String,
    name: Option<String>,
    pub html_url: String,
    #[serde(default)]
    draft: bool,
    #[serde(default)]
    prerelease: bool,
    /// None for a draft.
    pub published_at: Option<String>,
}

impl Release {
    /// Out for everyone: not a draft, not a pre-release.
    fn out(&self) -> bool {
        !self.draft && !self.prerelease && self.published_at.is_some()
    }

    /// Whether a milestone of this name is what it releases: the name is its
    /// name or tag, or has its version in it.
    pub fn reaches(&self, milestone: &str) -> bool {
        let same = |s: &str| s.trim().eq_ignore_ascii_case(milestone.trim());
        if same(&self.tag_name) || self.name.as_deref().is_some_and(same) {
            return true;
        }
        let Some((part, version)) = versions(&self.tag_name).pop() else {
            return false;
        };
        let named = versions(milestone);
        // "1.4 to 1.5" is no one version. And in a repository with several parts, "cli-v1.4.0" is the cli's.
        matches!(named.as_slice(), [(_, v)] if *v == version)
            && milestone
                .to_ascii_lowercase()
                .contains(&part.to_ascii_lowercase())
    }
}

/// The versions in a text, each with what stands before it in the same word:
/// "cli-v1.4.0" is ("cli", [1, 4]). Zeros at the end don't count. A word that
/// goes on after the numbers, such as "1.4.0-beta", isn't one.
fn versions(text: &str) -> Vec<(&str, Vec<u64>)> {
    text.split(|c: char| c.is_whitespace() || "(),:;".contains(c))
        .filter_map(|word| {
            let (part, last) = word.rsplit_once(['-', '/', '@', '_']).unwrap_or(("", word));
            let bare = last.strip_prefix(['v', 'V']);
            let digits = bare.unwrap_or(last);
            // "2" alone may count anything: "Phase 2".
            if bare.is_none() && !digits.contains('.') {
                return None;
            }
            let mut v: Vec<u64> = digits
                .split('.')
                .map(|n| n.parse().ok())
                .collect::<Option<_>>()?;
            while v.len() > 1 && v.last() == Some(&0) {
                v.pop();
            }
            let plain = ["release", "version", "v"]
                .iter()
                .any(|p| part.eq_ignore_ascii_case(p));
            Some((if plain { "" } else { part }, v))
        })
        .collect()
}

impl Reader {
    /// The latest releases that are out.
    pub async fn releases(&self, repo: &str) -> Result<Vec<Release>> {
        let all: Vec<Release> = self
            .read(Request::read(format!("/repos/{repo}/releases"))?.param("per_page", 10))
            .await?;
        Ok(all.into_iter().filter(Release::out).collect())
    }
}

/// Whether a `release` webhook says that one came out.
pub fn came_out(body: &Value) -> bool {
    let r = &body["release"];
    matches!(body["action"].as_str(), Some("published" | "released"))
        && r["draft"] != true
        && r["prerelease"] != true
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::fixtures;
    use serde_json::json;

    #[test]
    fn which_milestone_it_reaches() {
        let reaches = |tag: &str, name: &str, milestone: &str| {
            let mut r = fixtures::release(tag, "2026-12-23T10:00:00Z");
            r["name"] = json!(name);
            serde_json::from_value::<Release>(r)
                .unwrap()
                .reaches(milestone)
        };
        for (tag, name, milestone) in [
            ("v1.4.0", "", "1.4"),
            ("v1.4.0", "", "LucidHarmony 1.4"),
            ("v1.4", "", "1.4.0"),
            ("1.4.2", "", "v1.4.2 (fixes)"),
            ("v2", "", "2.0 launch"),
            ("release-1.4.0", "", "1.4"),
            ("cli-v1.4.0", "", "CLI 1.4"),
            ("v9", "Members can book", "members can book"),
            ("beta-3", "", "Beta-3"),
        ] {
            assert!(reaches(tag, name, milestone), "{tag} {milestone}");
        }
        for (tag, name, milestone) in [
            ("v1.4.1", "", "1.4"),
            ("v1.4.0", "", "1.40"),
            ("v1.4.0", "", "1.4.0-beta"),
            ("v1.4.0-rc.1", "", "1.4"),
            ("v1.4.0", "", "1.4 to 1.5"),
            ("cli-v1.4.0", "", "1.4"),
            ("v2", "", "Phase 2"),
            ("nightly", "Nightly", "1.4"),
            ("v1.4.0", "", "Launch"),
        ] {
            assert!(!reaches(tag, name, milestone), "{tag} {milestone}");
        }
    }

    #[test]
    fn drafts_and_previews_are_not_out() {
        let hook = |action: &str, pre: bool| {
            came_out(&json!({ "action": action, "release": { "draft": false, "prerelease": pre } }))
        };
        assert!(hook("published", false) && hook("released", false));
        assert!(!hook("published", true) && !hook("edited", false));
        let mut r = fixtures::release("v1", "2026-12-23T10:00:00Z");
        r["draft"] = json!(true);
        assert!(!serde_json::from_value::<Release>(r).unwrap().out());
    }
}
