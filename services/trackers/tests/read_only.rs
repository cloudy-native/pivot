//! Nothing here can write to GitHub or Linear. That no other code uses an
//! HTTP client is checked in jira/tests/read_only.rs.

fn squash(path: &str) -> String {
    let src = std::fs::read_to_string(format!("{}/{path}", env!("CARGO_MANIFEST_DIR"))).unwrap();
    src.lines()
        .filter(|l| !l.trim_start().starts_with("//"))
        .collect::<String>()
        .chars()
        .filter(|c| !c.is_whitespace())
        .collect()
}

#[test]
fn github_gets_only_get_and_linear_only_queries() {
    let src = squash("src/http.rs");
    assert!(src.contains("constGITHUB:&str=\"https://api.github.com\";"));
    assert!(src.contains("constLINEAR:&str=\"https://api.linear.app/graphql\";"));
    assert_eq!(src.matches("https://").count(), 2, "two addresses");
    assert_eq!(src.matches(".send()").count(), 1, "one call");
    assert_eq!(src.matches(".post(LINEAR)").count(), 1);
    assert_eq!(src.matches(".post(").count(), 1);
    assert_eq!(src.matches(".body(").count(), 1);
    assert!(src.contains(".body(query)"));
    assert_eq!(
        src.matches(".get(format!(\"{GITHUB}{}\",req.path()))")
            .count(),
        1
    );
    assert!(src.contains("redirect::Policy::none()"));
    for no in [
        ".put(",
        ".patch(",
        ".delete(",
        ".request(",
        "Method",
        ".json(",
        ".form(",
        ".multipart(",
    ] {
        assert!(!src.contains(no), "{no}");
    }
}

#[test]
fn the_queries_are_fixed_and_only_read() {
    let src = squash("src/lib.rs");
    let src = src.split("#[cfg(test)]modtests").next().unwrap();
    assert!(!src.to_lowercase().contains("mutation"));
    // Two queries, constants, and the only text put in a request's "query".
    assert_eq!(src.matches("&str=\"query").count(), 2);
    assert_eq!(src.matches("\"query\":").count(), 2);
    assert!(src.contains("\"query\":TEAMS}") && src.contains("\"query\":TEAM_ISSUES,"));
    // Only this crate can make a request.
    assert!(!src.contains("pubenumAsk") && src.contains("pubstructRequest(Ask);"));
}
