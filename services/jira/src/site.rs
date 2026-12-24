//! Jira Cloud site URLs. Only `https://<name>.atlassian.net` is accepted, so a
//! connection can't be pointed at an arbitrary host (no SSRF through Stephen).

use crate::{Error, Result};

/// Normalize what a person typed ("acme", "acme.atlassian.net",
/// "https://acme.atlassian.net/jira/software/...") to `https://acme.atlassian.net`.
pub fn normalize(input: &str) -> Result<String> {
    let s = input.trim().to_ascii_lowercase();
    let s = s
        .strip_prefix("https://")
        .or_else(|| s.strip_prefix("http://"))
        .unwrap_or(&s);
    let host = s.split(['/', '?', '#']).next().unwrap_or("");
    let name = host.strip_suffix(".atlassian.net").unwrap_or(host);
    let ok = !name.is_empty()
        && name.len() <= 63
        && !name.starts_with('-')
        && !name.ends_with('-')
        && name
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-');
    if !ok || host.contains('@') || host.contains(':') {
        return Err(Error::Invalid(
            "Use your Jira Cloud site, like https://your-team.atlassian.net".into(),
        ));
    }
    Ok(format!("https://{name}.atlassian.net"))
}

#[cfg(test)]
mod tests {
    use super::normalize;

    #[test]
    fn accepts_cloud_sites_only() {
        for (i, want) in [
            ("sharrison", "https://sharrison.atlassian.net"),
            (
                "https://sharrison.atlassian.net/",
                "https://sharrison.atlassian.net",
            ),
            (
                " HTTPS://Acme-1.atlassian.net/jira/software/projects/DIN/boards/1 ",
                "https://acme-1.atlassian.net",
            ),
        ] {
            assert_eq!(normalize(i).unwrap(), want);
        }
        for bad in [
            "",
            "https://evil.example.com",
            "https://acme.atlassian.net.evil.com",
            "https://user@acme.atlassian.net",
            "https://acme.atlassian.net:8443",
            "169.254.169.254",
            "a.b.atlassian.net",
        ] {
            assert!(normalize(bad).is_err(), "{bad}");
        }
    }
}
