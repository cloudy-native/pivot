//! A load test, run by hand (docs/load-test.md): the traffic of a day's Free users in their busiest hour, against a
//! database loaded with load.sql, ramping up until something gives. The gateway's and Lambda's limits are modelled here;
//! the database's come from how it is run. Prints one line per step, and what each request took in the last one.
use super::*;
use std::{
    sync::atomic::{AtomicU32, AtomicU64, AtomicUsize, Ordering::Relaxed},
    time::{Duration, Instant},
};
use tokio::{sync::Semaphore, time::sleep};

fn setting<T: std::str::FromStr>(name: &str, default: T) -> T {
    std::env::var(name)
        .ok()
        .and_then(|v| v.parse().ok())
        .unwrap_or(default)
}

/// What one person who uses Pivot that day does. Guesses: change them here.
mod day {
    pub const AGENT_SESSIONS: f64 = 3.0;
    pub const VISITS: f64 = 4.0;
    /// Share of the day's use that falls in its busiest hour.
    pub const BUSIEST_HOUR: f64 = 0.12;
    /// Share of visits that open History (LOAD_HISTORY), the dearest thing to read.
    pub const HISTORY: f64 = 1.0;
    /// Share of agent sessions with a tab open, which reads everything again after each change.
    pub const TAB_OPEN: f64 = 0.5;
}

struct Load {
    app: Router,
    /// The API Lambdas allowed at once.
    lambdas: Semaphore,
    /// Time in a request that isn't the database: DynamoDB, the sockets.
    other: Duration,
    /// API Gateway's token bucket: requests left, and when that was. Steady rate and burst.
    bucket: Mutex<(f64, Instant)>,
    rate: f64,
    burst: f64,
    history: f64,
    workspaces: u32,
    seed: AtomicU64,
    log: Mutex<Vec<(&'static str, f64)>>,
    refused_gateway: AtomicUsize,
    refused_lambda: AtomicUsize,
    failed: AtomicUsize,
    busiest: AtomicUsize,
    running: AtomicUsize,
    task: AtomicU32,
}

impl Load {
    fn random(&self) -> f64 {
        // SplitMix64, so a run can be repeated.
        let mut z = self
            .seed
            .fetch_add(0x9E37_79B9_7F4A_7C15, Relaxed)
            .wrapping_add(0x9E37_79B9_7F4A_7C15);
        z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
        ((z ^ (z >> 31)) >> 11) as f64 / (1u64 << 53) as f64
    }

    fn admitted(&self) -> bool {
        let mut b = self.bucket.lock().unwrap();
        let now = Instant::now();
        b.0 = (b.0 + now.duration_since(b.1).as_secs_f64() * self.rate).min(self.burst);
        b.1 = now;
        let ok = b.0 >= 1.0;
        if ok {
            b.0 -= 1.0;
        }
        ok
    }

    async fn send(
        &self,
        name: &'static str,
        req: Request<Body>,
    ) -> Option<(Option<String>, Value)> {
        if !self.admitted() {
            self.refused_gateway.fetch_add(1, Relaxed);
            return None;
        }
        // No queue in front of Lambda for a request someone waits for: over the limit it is refused.
        let Ok(_lambda) = self.lambdas.try_acquire() else {
            self.refused_lambda.fetch_add(1, Relaxed);
            return None;
        };
        self.busiest
            .fetch_max(self.running.fetch_add(1, Relaxed) + 1, Relaxed);
        let start = Instant::now();
        sleep(self.other).await;
        let res = self.app.clone().oneshot(req).await.unwrap();
        let status = res.status();
        let sid = res
            .headers()
            .get("mcp-session-id")
            .map(|v| v.to_str().unwrap().to_owned());
        let bytes = res.into_body().collect().await.unwrap().to_bytes();
        self.running.fetch_sub(1, Relaxed);
        let v: Value = serde_json::from_slice(&bytes).unwrap_or(Value::Null);
        let took = start.elapsed().as_secs_f64() * 1000.0;
        self.log.lock().unwrap().push((name, took));
        // API Gateway gives up at 30 seconds, the Lambda at 29.
        if !status.is_success() || v["result"]["isError"] == true || took > 29_000.0 {
            if self.failed.fetch_add(1, Relaxed) < 5 {
                eprintln!("{name}: {status} {v}");
            }
            return None;
        }
        Some((sid, v))
    }

    async fn web(
        &self,
        w: u32,
        name: &'static str,
        method: &str,
        path: &str,
        body: Value,
    ) -> Option<Value> {
        let req = Request::builder()
            .method(method)
            .uri(path)
            .header("content-type", "application/json")
            .extension(ctx_for(
                &format!("load-{w}"),
                &format!("load{w}@example.com"),
            ));
        let body = if body.is_null() {
            Body::empty()
        } else {
            Body::from(body.to_string())
        };
        self.send(name, req.body(body).unwrap()).await.map(|r| r.1)
    }

    async fn agent(
        &self,
        w: u32,
        sid: Option<&str>,
        name: &'static str,
        method: &str,
        params: Value,
    ) -> Option<(Option<String>, Value)> {
        let mut req = Request::builder()
            .method("POST")
            .uri("/mcp")
            .header("authorization", format!("Bearer pvt_{w:064x}"));
        if let Some(s) = sid {
            req = req.header("mcp-session-id", s);
        }
        let body = json!({ "jsonrpc": "2.0", "id": 1, "method": method, "params": params });
        self.send(name, req.body(Body::from(body.to_string())).unwrap())
            .await
    }

    /// What Home reads when it opens, and again after each change made elsewhere.
    async fn read_all(&self, w: u32) -> Option<Value> {
        let snap = self
            .web(w, "GET snapshot", "GET", "/api/snapshot", Value::Null)
            .await;
        self.web(w, "GET today", "GET", "/api/today", Value::Null)
            .await;
        self.web(
            w,
            "GET history",
            "GET",
            "/api/history?since=yesterday&agents=true&limit=20",
            Value::Null,
        )
        .await;
        snap
    }

    async fn think(&self) {
        sleep(Duration::from_millis(300 + (self.random() * 700.0) as u64)).await;
    }

    async fn visit(self: Arc<Self>, w: u32) {
        let Some(snap) = self.read_all(w).await else {
            return;
        };
        let issues = snap["issues"].as_array().unwrap();
        for i in 0..4 {
            self.think().await;
            let at = (self.random() * issues.len() as f64) as usize;
            let id = issues[at]["id"].as_str().unwrap();
            self.web(
                w,
                "GET task",
                "GET",
                &format!("/api/issues/{id}/detail"),
                Value::Null,
            )
            .await;
            if i < 2 {
                self.think().await;
                let priority = if issues[at]["priority"] == "high" {
                    "medium"
                } else {
                    "high"
                };
                self.web(
                    w,
                    "PATCH task",
                    "PATCH",
                    &format!("/api/issues/{id}"),
                    json!({ "priority": priority }),
                )
                .await;
            }
        }
        if self.random() < self.history {
            self.web(w, "GET history page", "GET", "/api/history", Value::Null)
                .await;
        }
    }

    async fn session(self: Arc<Self>, w: u32) {
        let tab = self.random() < day::TAB_OPEN;
        let init = json!({ "protocolVersion": "2025-06-18", "capabilities": {}, "clientInfo": { "name": "load", "version": "1" } });
        let Some((Some(sid), _)) = self
            .agent(w, None, "MCP initialize", "initialize", init)
            .await
        else {
            return;
        };
        self.agent(w, Some(&sid), "MCP tools/list", "tools/list", json!({}))
            .await;
        // Tasks 11 to 16 of every 20 start out ready (load.sql); another session may hold one by now.
        let i = self.task.fetch_add(1, Relaxed) % 6 + 11;
        let task = format!("P{}-{i}", i % 3);
        let text =
            "Went through the code, changed the part that was wrong and ran the tests again. "
                .repeat(4);
        let project = format!("https://github.com/load/repo-{}", i % 3);
        let calls: [(&'static str, &str, bool, Value); 9] = [
            (
                "MCP checkin",
                "checkin",
                true,
                json!({ "remote": project, "ephemeral": true, "branch": "main" }),
            ),
            ("MCP whats_next", "whats_next", false, json!({})),
            (
                "MCP start",
                "start",
                true,
                json!({ "task": task, "takeOver": true }),
            ),
            ("MCP log", "log", true, json!({ "task": task, "did": text })),
            (
                "MCP log",
                "log",
                true,
                json!({ "task": task, "found": text }),
            ),
            (
                "MCP link",
                "link",
                true,
                json!({ "task": task, "url": format!("https://github.com/load/repo/pull/{}", self.task.load(Relaxed) + 1000) }),
            ),
            (
                "MCP log",
                "log",
                true,
                json!({ "task": task, "next": text }),
            ),
            (
                "MCP verify",
                "verify",
                true,
                json!({ "task": task, "evidence": [{ "check": "1", "evidence": "run 13" }] }),
            ),
            ("MCP wrap_up", "wrap_up", true, json!({ "summary": text })),
        ];
        for (name, tool, write, args) in calls {
            self.think().await;
            let ok = self
                .agent(
                    w,
                    Some(&sid),
                    name,
                    "tools/call",
                    json!({ "name": tool, "arguments": args }),
                )
                .await;
            if write && tab && ok.is_some() {
                let me = self.clone();
                tokio::spawn(async move { me.read_all(w).await });
            }
        }
    }

    /// The traffic of `users` a day in their busiest hour, for `secs`.
    async fn drive(self: &Arc<Self>, users: f64, secs: f64) {
        let per_sec = users * (day::AGENT_SESSIONS + day::VISITS) * day::BUSIEST_HOUR / 3600.0;
        let end = Instant::now() + Duration::from_secs_f64(secs);
        let mut at = Instant::now();
        loop {
            at += Duration::from_secs_f64(-(1.0 - self.random()).ln() / per_sec);
            if at >= end {
                break;
            }
            tokio::time::sleep_until(at.into()).await;
            let w = 1 + (self.random() * self.workspaces as f64) as u32;
            if self.random() * (day::AGENT_SESSIONS + day::VISITS) < day::VISITS {
                tokio::spawn(self.clone().visit(w));
            } else {
                tokio::spawn(self.clone().session(w));
            }
        }
        tokio::time::sleep_until(end.into()).await;
    }
}

fn percentile(sorted: &[f64], p: f64) -> f64 {
    sorted
        .get(((sorted.len() as f64 * p) as usize).min(sorted.len().saturating_sub(1)))
        .copied()
        .unwrap_or(0.0)
}

/// CPU seconds the database has used, from the cgroup file LOAD_CPU names (v1's cpuacct.usage or v2's cpu.stat).
fn cpu() -> f64 {
    let text = std::env::var("LOAD_CPU")
        .ok()
        .and_then(|f| std::fs::read_to_string(f).ok())
        .unwrap_or_default();
    match text.lines().find_map(|l| l.strip_prefix("usage_usec ")) {
        Some(us) => us.trim().parse::<f64>().unwrap_or(0.0) / 1e6,
        None => text.trim().parse::<f64>().unwrap_or(0.0) / 1e9,
    }
}

#[tokio::test]
#[ignore = "a load test: see docs/load-test.md"]
async fn load() {
    let url =
        std::env::var("PIVOT_LOAD_PG").expect("PIVOT_LOAD_PG: a database with load.sql in it");
    let rate = setting("LOAD_GATEWAY_RATE", 100.0);
    let burst = rate * 2.0;
    let load = Arc::new(Load {
        app: router(App {
            db: Db(Arc::new(Pg::pooled(
                &url,
                Duration::from_millis(setting("LOAD_ROUND_TRIP_MS", 10)),
            ))),
            url: URL.into(),
            import: None,
            live: Some(::live::fixtures::live().0),
            push: None,
            github: None,
            trackers: None,
            ctx_cache: Default::default(),
            free: true,
        }),
        lambdas: Semaphore::new(setting("LOAD_LAMBDAS", 20)),
        other: Duration::from_millis(setting("LOAD_OTHER_MS", 15)),
        bucket: Mutex::new((burst, Instant::now())),
        rate,
        burst,
        history: setting("LOAD_HISTORY", day::HISTORY),
        workspaces: setting("LOAD_WORKSPACES", 2000),
        seed: AtomicU64::new(setting("LOAD_SEED", 1)),
        log: Default::default(),
        refused_gateway: Default::default(),
        refused_lambda: Default::default(),
        failed: Default::default(),
        busiest: Default::default(),
        running: Default::default(),
        task: Default::default(),
    });
    let steps = std::env::var("LOAD_USERS").unwrap_or("500,1000,2000,4000,8000".into());
    let secs = setting("LOAD_SECS", 30.0);
    println!(
        "users/day   req/s  p50 ms  p95 ms  p99 ms  db cpu s/s  busiest lambdas  gateway 429  lambda 503  failed"
    );
    let mut last = Vec::new();
    for users in steps.split(',').map(|s| s.trim().parse::<f64>().unwrap()) {
        // An agent session lasts about 10 seconds here: let the step's traffic build up first.
        load.drive(users, 12.0).await;
        load.log.lock().unwrap().clear();
        for n in [
            &load.refused_gateway,
            &load.refused_lambda,
            &load.failed,
            &load.busiest,
        ] {
            n.store(0, Relaxed);
        }
        let (cpu0, t0) = (cpu(), Instant::now());
        load.drive(users, secs).await;
        let (used, took) = (cpu() - cpu0, t0.elapsed().as_secs_f64());
        last = std::mem::take(&mut *load.log.lock().unwrap());
        let mut ms: Vec<f64> = last.iter().map(|x| x.1).collect();
        ms.sort_by(f64::total_cmp);
        println!(
            "{users:>9} {:>7.1} {:>7.0} {:>7.0} {:>7.0} {:>11.3} {:>16} {:>12} {:>11} {:>7}",
            ms.len() as f64 / took,
            percentile(&ms, 0.5),
            percentile(&ms, 0.95),
            percentile(&ms, 0.99),
            used / took,
            load.busiest.load(Relaxed),
            load.refused_gateway.load(Relaxed),
            load.refused_lambda.load(Relaxed),
            load.failed.load(Relaxed),
        );
    }
    let mut by: std::collections::BTreeMap<&str, Vec<f64>> = Default::default();
    for (name, ms) in last {
        by.entry(name).or_default().push(ms);
    }
    println!("\nlast step           count  p50 ms  p95 ms");
    for (name, mut ms) in by {
        ms.sort_by(f64::total_cmp);
        println!(
            "{name:<18} {:>6} {:>7.0} {:>7.0}",
            ms.len(),
            percentile(&ms, 0.5),
            percentile(&ms, 0.95)
        );
    }
}
