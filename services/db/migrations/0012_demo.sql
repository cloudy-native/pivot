-- Demo projects are opt-in, and marked so they can be removed together.
-- A new workspace starts empty; the app offers to add them.
--
-- Same Data API rules as 0001: CAST(x AS t), no colon before a word.

ALTER TABLE projects ADD COLUMN demo boolean NOT NULL DEFAULT false;

-- Every workspace used to be seeded with these seven. One that has been renamed
-- counts as the person's own.
UPDATE projects SET demo = true
WHERE (key, name) IN (
  ('TIDE', 'Tidepool synth'), ('RECIPE', 'Recipe agent'), ('BOOK', 'Family photo book'),
  ('CHESS', 'Chess engine'), ('BOT', 'Crypto trading bot'), ('POD', 'Podcast summariser'),
  ('SITE', 'Personal site'));

CREATE OR REPLACE FUNCTION project_json(p projects) RETURNS jsonb LANGUAGE sql STABLE AS $$
  SELECT jsonb_build_object('id', p.id, 'key', p.key, 'short', p.short, 'color', p.color, 'name', p.name,
    'nextNumber', p.next_number,
    'stage', p.stage, 'stageNote', p.stage_note, 'stageAt', iso(p.stage_at),
    'wakeOn', p.wake_on, 'idleDays', p.idle_days, 'brief', p.brief, 'rules', p.rules,
    'checkWarnings', p.check_warnings, 'createdAt', iso(p.created_at), 'activeAt', iso(p.active_at),
    'demo', p.demo)
$$;
