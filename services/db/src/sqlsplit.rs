//! Split a SQL script into statements (the Data API runs one at a time).
//! Understands quotes, dollar-quoted bodies and comments; drops comments.

pub fn split(sql: &str) -> Vec<String> {
    let b = sql.as_bytes();
    let mut out = Vec::new();
    let mut cur = String::new();
    let mut i = 0;
    while i < b.len() {
        let c = b[i];
        // -- line comment
        if c == b'-' && b.get(i + 1) == Some(&b'-') {
            while i < b.len() && b[i] != b'\n' {
                i += 1;
            }
            continue;
        }
        // /* block comment */
        if c == b'/' && b.get(i + 1) == Some(&b'*') {
            i += 2;
            while i < b.len() && !(b[i] == b'*' && b.get(i + 1) == Some(&b'/')) {
                i += 1;
            }
            i = (i + 2).min(b.len());
            cur.push(' ');
            continue;
        }
        // 'string' or "identifier" ('' and "" escape themselves)
        if c == b'\'' || c == b'"' {
            let start = i;
            i += 1;
            while i < b.len() {
                if b[i] == c {
                    if b.get(i + 1) == Some(&c) {
                        i += 2;
                        continue;
                    }
                    break;
                }
                i += 1;
            }
            i = (i + 1).min(b.len());
            cur.push_str(&sql[start..i]);
            continue;
        }
        // $tag$ ... $tag$
        if c == b'$'
            && let Some(len) = dollar_tag(&b[i..])
        {
            let tag = &sql[i..i + len];
            let body_start = i + len;
            let end = sql[body_start..]
                .find(tag)
                .map(|p| body_start + p + len)
                .unwrap_or(b.len());
            cur.push_str(&sql[i..end]);
            i = end;
            continue;
        }
        if c == b';' {
            push(&mut out, &mut cur);
            i += 1;
            continue;
        }
        // Copy one UTF-8 char.
        let ch = sql[i..].chars().next().unwrap();
        cur.push(ch);
        i += ch.len_utf8();
    }
    push(&mut out, &mut cur);
    out
}

/// Length of a `$tag$` opener at the start of `b`, if any.
fn dollar_tag(b: &[u8]) -> Option<usize> {
    let mut j = 1;
    while j < b.len() && (b[j].is_ascii_alphanumeric() || b[j] == b'_') {
        if j == 1 && b[j].is_ascii_digit() {
            return None; // $1 is a positional parameter
        }
        j += 1;
    }
    (b.get(j) == Some(&b'$')).then_some(j + 1)
}

fn push(out: &mut Vec<String>, cur: &mut String) {
    let s = cur.trim();
    if !s.is_empty() {
        out.push(s.to_owned());
    }
    cur.clear();
}

#[cfg(test)]
mod tests {
    use super::split;

    #[test]
    fn splits_and_strips_comments() {
        let s = split("-- hi; there\nCREATE TABLE a (x int); /* c; */ SELECT 'a;b', \"q;\" ;\n\n");
        assert_eq!(s, vec!["CREATE TABLE a (x int)", "SELECT 'a;b', \"q;\""]);
    }

    #[test]
    fn keeps_dollar_bodies_whole() {
        let s = split(
            "DO $$ BEGIN PERFORM 1; END $$; CREATE FUNCTION f() RETURNS int AS $fn$ SELECT 1; $fn$ LANGUAGE sql;",
        );
        assert_eq!(s.len(), 2);
        assert!(s[0].ends_with("END $$"));
        assert!(s[1].contains("$fn$ SELECT 1; $fn$"));
    }

    #[test]
    fn escaped_quotes() {
        assert_eq!(
            split("SELECT 'it''s; fine'; SELECT 2"),
            vec!["SELECT 'it''s; fine'", "SELECT 2"]
        );
    }
}
