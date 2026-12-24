//! The read-only guarantee, part 2. These tests read the workspace's source and
//! fail if any code could send Jira anything but a GET to an allowlisted
//! read endpoint:
//! - only `jira/src/http.rs` may use an HTTP client crate, and only `jira`
//!   may depend on one. The exceptions are `push` (notifications), whose
//!   transport posts to browsers' push services and refuses every other host,
//!   `github` (pull request status), whose transport can only reach
//!   api.github.com (github/tests/read_only.rs), and `trackers` (issues to
//!   import), whose transport can only read from GitHub and Linear
//!   (trackers/tests/read_only.rs). They know nothing of Jira,
//!   and neither Jira crate can use them;
//! - that file calls the client exactly once, with `.get(`, never another verb
//!   or a custom method, and does not follow redirects;
//! - the `Transport` trait has exactly one operation, `get`, taking a
//!   `ReadRequest` (which only allowlisted read paths can produce; see
//!   `src/guard.rs` tests).

use std::fs;
use std::path::{Path, PathBuf};

fn services() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .unwrap()
        .to_path_buf()
}

fn rust_files(dir: &Path, out: &mut Vec<PathBuf>) {
    for e in fs::read_dir(dir).unwrap().flatten() {
        let p = e.path();
        let name = p.file_name().unwrap().to_string_lossy().to_string();
        if p.is_dir() {
            if name != "target" && !name.starts_with('.') {
                rust_files(&p, out);
            }
        } else if name.ends_with(".rs") {
            out.push(p);
        }
    }
}

/// Source without whitespace or `//` comments, so formatting can't hide a call.
fn squash(src: &str) -> String {
    src.lines()
        .map(|l| match l.find("//") {
            Some(i) => &l[..i],
            None => l,
        })
        .collect::<String>()
        .chars()
        .filter(|c| !c.is_whitespace())
        .collect()
}

const HTTP_CRATES: &[&str] = &[
    "reqwest",
    "hyper",
    "ureq",
    "isahc",
    "surf",
    "curl",
    "attohttpc",
    "awc",
];

#[test]
fn only_the_jira_transport_uses_an_http_client() {
    let root = services();
    let mut files = Vec::new();
    rust_files(&root, &mut files);
    assert!(files.len() > 10, "found the workspace sources");
    let transport = root.join("jira/src/http.rs");
    for f in &files {
        if *f == transport
            || *f == root.join("push/src/http.rs")
            || *f == root.join("github/src/http.rs")
            || *f == root.join("trackers/src/http.rs")
            || f.ends_with("jira/tests/read_only.rs")
        {
            continue;
        }
        let src = squash(&fs::read_to_string(f).unwrap());
        for c in HTTP_CRATES {
            assert!(
                !src.contains(&format!("{c}::")) && !src.contains(&format!("use{c}")),
                "{} uses {c}; Jira calls must go through jira::Jira",
                f.display()
            );
        }
    }
}

#[test]
fn only_the_jira_crate_depends_on_an_http_client() {
    let root = services();
    for e in fs::read_dir(&root).unwrap().flatten() {
        let toml = e.path().join("Cargo.toml");
        let allowed = ["jira", "push", "github", "trackers"]
            .iter()
            .any(|c| e.file_name() == *c);
        if !toml.exists() || allowed {
            continue;
        }
        let src = fs::read_to_string(&toml).unwrap();
        for c in HTTP_CRATES {
            assert!(
                !src.lines()
                    .any(|l| l.trim_start().starts_with(&format!("{c} "))
                        || l.trim_start().starts_with(&format!("{c}="))
                        || l.trim_start().starts_with(&format!("{c}."))),
                "{} depends on {c}",
                toml.display()
            );
        }
    }
    let ws = fs::read_to_string(root.join("Cargo.toml")).unwrap();
    assert!(
        !ws.contains("reqwest"),
        "reqwest stays with the crates that need it"
    );
}

#[test]
fn notifications_cannot_reach_jira() {
    let root = services();
    let src = squash(&fs::read_to_string(root.join("push/src/http.rs")).unwrap());
    let guard = src.find("if!allowed(&m.endpoint){returnErr(").unwrap();
    let post = src.find(".post(&m.endpoint)").unwrap();
    assert!(guard < post, "the host is checked first");
    assert_eq!(src.matches(".send()").count(), 1, "one request");
    assert!(src.contains("redirect::Policy::none()"));
    for verb in [".get(", ".put(", ".patch(", ".delete(", ".request("] {
        assert!(!src.contains(verb), "{verb}");
    }
    let lib = fs::read_to_string(root.join("push/src/lib.rs")).unwrap();
    assert!(!lib.contains("atlassian"));
    let toml = |c: &str| fs::read_to_string(root.join(c).join("Cargo.toml")).unwrap();
    assert!(!toml("push").contains("\njira"));
    for c in ["jira", "importer"] {
        assert!(!toml(c).contains("\npush"), "{c}");
    }
}

#[test]
fn github_and_linear_cannot_reach_jira() {
    let root = services();
    let toml = |c: &str| fs::read_to_string(root.join(c).join("Cargo.toml")).unwrap();
    for other in ["github", "trackers"] {
        let http = root.join(other).join("src/http.rs");
        assert!(!squash(&fs::read_to_string(http).unwrap()).contains("atlassian"));
        assert!(!toml(other).contains("\njira"));
        for c in ["jira", "importer"] {
            assert!(!toml(c).contains(&format!("\n{other}")), "{c}");
        }
    }
}

#[test]
fn the_transport_sends_get_and_nothing_else() {
    let src = squash(&fs::read_to_string(services().join("jira/src/http.rs")).unwrap());
    for verb in [
        ".post(",
        ".put(",
        ".patch(",
        ".delete(",
        ".head(",
        ".request(",
        "Method::",
        "Method",
        ".body(",
        ".json(",
        ".form(",
        ".multipart(",
    ] {
        assert!(!src.contains(verb), "http.rs must not contain {verb}");
    }
    assert_eq!(src.matches("self.client.").count(), 1, "one client call");
    assert_eq!(
        src.matches("self.client.get(url)").count(),
        1,
        "and it is a GET"
    );
    assert!(
        src.contains("redirect(reqwest::redirect::Policy::none())"),
        "no redirects"
    );
}

#[test]
fn the_transport_trait_has_one_read_operation() {
    let src = squash(&fs::read_to_string(services().join("jira/src/lib.rs")).unwrap());
    let start = src.find("pubtraitTransport").expect("trait Transport");
    let body = &src[start..src[start..].find('}').unwrap() + start];
    assert_eq!(
        body,
        "pubtraitTransport:Send+Sync{asyncfnget(&self,req:&ReadRequest)->Result<RawResponse>;"
    );
    // ReadRequest has no method or body field to set.
    let guard = squash(&fs::read_to_string(services().join("jira/src/guard.rs")).unwrap());
    assert!(guard.contains("pubstructReadRequest{path:String,query:Vec<(String,String)>,}"));
}
