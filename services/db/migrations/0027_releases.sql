-- A release on GitHub closes the milestone it is named after (db/src/pivot/releases.rs).
--
-- Same Data API rules as 0001: CAST(x AS t), no colon before a word.

-- A release from before the milestone was made says nothing about it. For
-- milestones that exist already, this is when the migration ran.
ALTER TABLE milestones ADD COLUMN created_at timestamptz NOT NULL DEFAULT now();
-- The release that came out for it. One: a milestone that is opened again stays open.
ALTER TABLE milestones ADD COLUMN release_tag text CHECK (length(release_tag) <= 250);
ALTER TABLE milestones ADD COLUMN release_url text CHECK (length(release_url) <= 2000);

CREATE OR REPLACE FUNCTION milestone_json(m milestones) RETURNS jsonb LANGUAGE sql STABLE AS $$
  SELECT jsonb_build_object('id', m.id, 'projectId', m.project_id, 'name', m.name, 'description', m.description,
    'due', m.due, 'state', m.state, 'closedAt', iso(m.closed_at))
    || CASE WHEN m.release_url IS NULL THEN '{}'
       ELSE jsonb_build_object('release', jsonb_build_object('tag', m.release_tag, 'url', m.release_url)) END
$$;
