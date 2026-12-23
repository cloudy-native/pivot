-- Notifications when an agent needs you: on for a project unless muted.
-- Which devices get them is not here but in the live-updates table.
--
-- Same Data API rules as 0001: CAST(x AS t), no colon before a word.

ALTER TABLE projects ADD COLUMN notify boolean NOT NULL DEFAULT true;

CREATE OR REPLACE FUNCTION project_json(p projects) RETURNS jsonb LANGUAGE sql STABLE AS $$
  SELECT jsonb_build_object('id', p.id, 'key', p.key, 'short', p.short, 'color', p.color, 'name', p.name,
    'nextNumber', p.next_number,
    'stage', p.stage, 'stageNote', p.stage_note, 'stageAt', iso(p.stage_at),
    'wakeOn', p.wake_on, 'idleDays', p.idle_days, 'brief', p.brief, 'rules', p.rules,
    'checkWarnings', p.check_warnings, 'notify', p.notify, 'createdAt', iso(p.created_at), 'activeAt', iso(p.active_at),
    'demo', p.demo)
$$;

DROP TRIGGER record_change ON projects;
CREATE TRIGGER record_change AFTER INSERT OR UPDATE OR DELETE ON projects FOR EACH ROW EXECUTE FUNCTION record_change(
  'project', 'name=name', 'key=key', 'short=badge', 'color=color', 'stage=stage', 'stage_note=stageNote',
  'wake_on=wakeOn', 'idle_days=idleDays', 'brief=brief', 'rules=rules', 'check_warnings=checkWarnings',
  'notify=notify');
