-- Project badges: a two-character short name and a colour, shown wherever the
-- project is (sidebar, Home, project header). Unique per workspace; the
-- project key (task prefix) is unchanged.
--
-- Same Data API rules as 0001: CAST(x AS t), no colon before a word.

-- Mirrors PROJECT_COLORS in web/src/data/rules.ts.
CREATE FUNCTION pivot_color(n integer) RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT (ARRAY['#3b5bdb', '#e8590c', '#2b8a3e', '#c2255c', '#7048e8', '#0c8599',
                '#a61e4d', '#5c940d', '#1971c2', '#d9480f', '#862e9c', '#495057'])[1 + (n % 12)]
$$;

-- A free badge: initials of the first two words, else the first two letters,
-- else the key's, else the first letter with each later letter or a digit.
-- Mirrors projectShort() in web/src/data/rules.ts.
CREATE FUNCTION pivot_short(ws uuid, name text, pkey text, skip uuid) RETURNS text LANGUAGE plpgsql AS $$
DECLARE
  words text[] := regexp_split_to_array(trim(regexp_replace(upper(COALESCE(name, '')), '[^A-Z0-9]+', ' ', 'g')), ' ');
  letters text := regexp_replace(upper(COALESCE(name, '')), '[^A-Z0-9]', '', 'g');
  first text;
  tries text[] := '{}';
  t text;
  a text;
  b text;
BEGIN
  IF array_length(words, 1) >= 2 AND words[1] <> '' THEN
    tries := tries || (left(words[1], 1) || left(words[2], 1));
  END IF;
  tries := tries || left(letters, 2) || left(upper(COALESCE(pkey, '')), 2);
  first := COALESCE(substring(letters FROM '[A-Z]'), substring(upper(COALESCE(pkey, '')) FROM '[A-Z]'), 'P');
  FOR i IN (strpos(letters, first) + 1) .. length(letters) LOOP
    tries := tries || (first || substr(letters, i, 1));
  END LOOP;
  FOREACH b IN ARRAY regexp_split_to_array('23456789ABCDEFGHIJKLMNOPQRSTUVWXYZ', '') LOOP
    tries := tries || (first || b);
  END LOOP;
  FOREACH t IN ARRAY tries LOOP
    IF t ~ '^[A-Z][A-Z0-9]$' AND NOT EXISTS (
      SELECT 1 FROM projects p WHERE p.workspace_id = ws AND p.short = t AND p.id IS DISTINCT FROM skip
    ) THEN
      RETURN t;
    END IF;
  END LOOP;
  FOREACH a IN ARRAY regexp_split_to_array('ABCDEFGHIJKLMNOPQRSTUVWXYZ', '') LOOP
    FOREACH b IN ARRAY regexp_split_to_array('ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789', '') LOOP
      IF NOT EXISTS (SELECT 1 FROM projects p WHERE p.workspace_id = ws AND p.short = a || b AND p.id IS DISTINCT FROM skip) THEN
        RETURN a || b;
      END IF;
    END LOOP;
  END LOOP;
  RAISE EXCEPTION 'No free project badge left';
END
$$;

ALTER TABLE projects ADD COLUMN short text, ADD COLUMN color text;

-- Existing projects, oldest first, so badges and colours follow creation order.
DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT id, workspace_id, name, key,
      CAST(row_number() OVER (PARTITION BY workspace_id ORDER BY created_at, key) AS integer) - 1 AS n
    FROM projects ORDER BY workspace_id, created_at, key
  LOOP
    UPDATE projects SET short = pivot_short(r.workspace_id, r.name, r.key, r.id), color = pivot_color(r.n)
    WHERE id = r.id;
  END LOOP;
END
$$;

ALTER TABLE projects
  ALTER COLUMN short SET NOT NULL,
  ALTER COLUMN color SET NOT NULL,
  ADD CONSTRAINT projects_short_format CHECK (short ~ '^[A-Z][A-Z0-9]$'),
  ADD CONSTRAINT projects_color_format CHECK (color ~ '^#[0-9a-f]{6}$'),
  ADD CONSTRAINT projects_short_unique UNIQUE (workspace_id, short);

-- Every insert path (REST, MCP capture, import, conversion, seed) gets a badge
-- and the next colour unless it names its own.
CREATE FUNCTION projects_badge() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.short IS NULL OR NEW.short = '' THEN
    NEW.short := pivot_short(NEW.workspace_id, NEW.name, NEW.key, NEW.id);
  ELSE
    NEW.short := upper(NEW.short);
  END IF;
  IF NEW.color IS NULL OR NEW.color = '' THEN
    NEW.color := pivot_color(CAST((SELECT count(*) FROM projects p WHERE p.workspace_id = NEW.workspace_id) AS integer));
  ELSE
    NEW.color := lower(NEW.color);
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER projects_badge BEFORE INSERT ON projects FOR EACH ROW EXECUTE FUNCTION projects_badge();

CREATE OR REPLACE FUNCTION project_json(p projects) RETURNS jsonb LANGUAGE sql STABLE AS $$
  SELECT jsonb_build_object('id', p.id, 'key', p.key, 'short', p.short, 'color', p.color, 'name', p.name,
    'nextNumber', p.next_number,
    'stage', p.stage, 'stageNote', p.stage_note, 'stageAt', iso(p.stage_at),
    'wakeOn', p.wake_on, 'idleDays', p.idle_days, 'brief', p.brief, 'rules', p.rules,
    'checkWarnings', p.check_warnings, 'createdAt', iso(p.created_at), 'activeAt', iso(p.active_at))
$$;
