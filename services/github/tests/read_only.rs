//! The transport sends listed requests and nothing else. That no other code
//! uses an HTTP client is checked in jira/tests/read_only.rs.

fn squash(path: &str) -> String {
    let src = std::fs::read_to_string(format!("{}/{path}", env!("CARGO_MANIFEST_DIR"))).unwrap();
    src.lines()
        .map(|l| l.split("// ").next().unwrap())
        .collect::<String>()
        .chars()
        .filter(|c| !c.is_whitespace())
        .collect()
}

#[test]
fn the_transport_sends_listed_requests_to_github_only() {
    let src = squash("src/http.rs");
    assert!(src.contains("constAPI:&str=\"https://api.github.com\";"));
    assert!(src.contains("leturl=format!(\"{API}{}\",req.path());"));
    assert_eq!(src.matches("https://").count(), 1, "one host");
    assert_eq!(src.matches(".send()").count(), 1, "one call");
    assert_eq!(src.matches(".post(").count(), 1);
    assert_eq!(src.matches(".get(url)").count(), 1);
    assert!(src.contains("ifreq.is_post(){self.0.post(url)}else{self.0.get(url)}"));
    assert!(src.contains("redirect::Policy::none()"));
    for no in [
        ".put(",
        ".patch(",
        ".delete(",
        ".request(",
        "Method",
        ".body(",
        ".json(",
        ".form(",
        ".multipart(",
    ] {
        assert!(!src.contains(no), "{no}");
    }
}

#[test]
fn requests_are_made_only_from_the_list() {
    let src = squash("src/guard.rs");
    assert!(
        src.contains("pubstructRequest{post:bool,path:String,query:Vec<(&'staticstr,String)>,}"),
        "no body, no public fields"
    );
    assert_eq!(src.matches("Ok(Self{").count(), 1, "one constructor");
    assert_eq!(github::guard::POSTS.len(), 2, "a third needs arguing for");
}
