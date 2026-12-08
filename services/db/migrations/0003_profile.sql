-- Per-member working preferences the AI reads when it assigns and ranks work:
-- free-text priorities and work style, plus an optional persona
-- (docs/personas.md). Visible to the workspace, editable only by the member.
--
-- Same Data API rules as 0001: CAST(x AS t), no colon before a word.

ALTER TABLE members
  ADD COLUMN priorities text NOT NULL DEFAULT '' CHECK (length(priorities) <= 4000),
  ADD COLUMN work_style text NOT NULL DEFAULT '' CHECK (length(work_style) <= 4000),
  ADD COLUMN persona text CHECK (persona IN ('solo', 'product', 'lead', 'engineer', 'stakeholder', 'agent'));

CREATE OR REPLACE FUNCTION member_json(m members) RETURNS jsonb LANGUAGE sql STABLE AS $$
  SELECT jsonb_build_object('id', m.id, 'name', m.name, 'initials', m.initials, 'color', m.color,
    'priorities', m.priorities, 'workStyle', m.work_style, 'persona', m.persona)
$$;
