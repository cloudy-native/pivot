-- Workspaces for the load test (load.rs), numbered 1 to :n, at the size of Free ones: 3 projects, 40 to 160 tasks and one
-- in ten at the quota of 300, with notes, history and sessions. Triggers are off, so the history is written here.
SET session_replication_role = replica;
CREATE FUNCTION pg_temp.id(kind text, a int, b int DEFAULT 0, c int DEFAULT 0) RETURNS uuid LANGUAGE sql IMMUTABLE AS
  $$ SELECT CAST(md5(kind || '.' || a || '.' || b || '.' || c) AS uuid) $$;
CREATE TEMP TABLE w AS SELECT n, CASE WHEN n % 10 = 0 THEN 300 ELSE 40 + n * 37 % 121 END AS tasks FROM generate_series(1, :n) n;
CREATE TEMP TABLE t AS SELECT n, i, i % 3 AS p, pg_temp.id('issue', n, i) AS id, now() - random() * interval '60 days' AS at,
    CASE WHEN i % 20 < 11 THEN 'done' WHEN i % 20 < 17 THEN 'ready' WHEN i % 20 = 17 THEN 'doing' WHEN i % 20 = 18 THEN 'needs_you' ELSE 'later' END AS status
  FROM w, generate_series(1, w.tasks) i;

INSERT INTO workspaces (id, name, owner_sub, plan) SELECT pg_temp.id('ws', n), 'Load ' || n, 'load-' || n, 'free' FROM w;
INSERT INTO members (id, workspace_id, sub, email, name, initials, color)
  SELECT pg_temp.id('me', n), pg_temp.id('ws', n), 'load-' || n, 'load' || n || '@example.com', 'Load', 'L', '#3b5bdb' FROM w;
INSERT INTO api_tokens (workspace_id, member_id, name, token_hash, last_used_at)
  SELECT pg_temp.id('ws', n), pg_temp.id('me', n), 'load', encode(sha256(convert_to('pvt_' || lpad(to_hex(n), 64, '0'), 'UTF8')), 'hex'), now() FROM w;
INSERT INTO projects (id, workspace_id, key, name, next_number, brief, rules, short, color)
  SELECT pg_temp.id('project', n, p), pg_temp.id('ws', n), 'P' || p, 'Project ' || p, 1001, repeat('What it is for. ', 60), repeat('Run the tests. ', 20), 'P' || p, '#3b5bdb'
  FROM w, generate_series(0, 2) p;
INSERT INTO places (workspace_id, project_id, kind, location)
  SELECT pg_temp.id('ws', n), pg_temp.id('project', n, p), 'git', 'github.com/load/repo-' || p FROM w, generate_series(0, 2) p;
INSERT INTO sessions (id, workspace_id, project_id, member_id, agent, model, repo, branch, device, summary, cost_usd, started_at, ended_at)
  SELECT pg_temp.id('session', n, k), pg_temp.id('ws', n), pg_temp.id('project', n, k % 3), pg_temp.id('me', n), 'claude-code 2.1', 'claude', 'github.com/load/repo-' || k % 3,
    'main', 'Mac', repeat('Did this and that. ', 25), 1.5, now() - k * interval '16 hours', now() - k * interval '16 hours' + interval '40 minutes'
  FROM w, generate_series(1, 60) k;
INSERT INTO issues (id, workspace_id, project_id, key, type, summary, description, status, priority, reporter_id, rank, created_at, updated_at, done_when, needs_where, needs_step)
  SELECT id, pg_temp.id('ws', n), pg_temp.id('project', n, p), 'P' || p || '-' || i, 'task', 'Task ' || i || ' makes something work the way it should', repeat('Why it matters and how. ', 25),
    status, 'medium', pg_temp.id('me', n), i, at, at + interval '1 hour',
    jsonb_build_array(jsonb_build_object('text', 'The tests pass', 'evidence', 'run 12'), jsonb_build_object('text', 'It shows in the app', 'evidence', CASE WHEN status = 'done' THEN 'seen' END)),
    CASE WHEN status = 'needs_you' THEN 'Mac' END, CASE WHEN status = 'needs_you' THEN 'Try it' ELSE '' END FROM t;
INSERT INTO comments (workspace_id, issue_id, author_id, body, kind, created_at, session_id)
  SELECT pg_temp.id('ws', n), id, pg_temp.id('me', n), repeat('Did a thing and found another. ', 10), 'log', at + k * interval '5 minutes', pg_temp.id('session', n, 1 + i % 60)
  FROM t, generate_series(1, 4) k;
INSERT INTO issue_refs (workspace_id, issue_id, kind, url) SELECT pg_temp.id('ws', n), id, 'pr', 'https://github.com/load/repo/pull/' || i FROM t WHERE i % 2 = 0;
-- Eight entries a task, in the last 60 sessions' hours.
INSERT INTO changes (workspace_id, at, member_id, via, session_id, agent, kind, action, project_id, issue_id, label, title, fields)
  SELECT pg_temp.id('ws', n), now() - s * interval '16 hours' + k * interval '4 minutes', pg_temp.id('me', n), 'agent', pg_temp.id('session', n, s), 'claude-code 2.1',
    'task', CASE WHEN k = 1 THEN 'created' ELSE 'changed' END, pg_temp.id('project', n, p), id, 'P' || p || '-' || i, 'Task ' || i,
    '[{"field": "status", "from": "ready", "to": "doing"}]'
  FROM t, generate_series(1, 8) k, LATERAL (SELECT 1 + (i + k / 4) % 60 AS s) x;
SET session_replication_role = origin;
VACUUM ANALYZE;
SELECT count(*) AS workspaces, pg_size_pretty(pg_database_size(current_database())) AS size FROM workspaces;
