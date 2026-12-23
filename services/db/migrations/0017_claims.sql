-- A task in Doing belongs to the agent session that started it, so two agents can't take the same task. `start` claims
-- it in the same transaction that moves it to Doing (repo::start_issue); another session gets a refusal, unless the
-- claim has gone stale or the human said to take it over.
--
-- No foreign key: a claim naming a session that no longer exists is simply free.
--
-- Same Data API rules as 0001: CAST(x AS t), no colon before a word.

ALTER TABLE issues ADD COLUMN claimed_by uuid;
ALTER TABLE issues ADD COLUMN claimed_at timestamptz;

-- Leaving Doing, by any path (app, agent, import), lets go of the claim.
CREATE FUNCTION release_claim() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status <> 'doing' THEN
    NEW.claimed_by := NULL;
    NEW.claimed_at := NULL;
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER release_claim BEFORE UPDATE OF status ON issues FOR EACH ROW EXECUTE FUNCTION release_claim();

-- Tasks already in Doing: the open session that last logged on them in the past day, as `start` used to warn.
UPDATE issues i SET claimed_by = c.session_id, claimed_at = c.created_at
FROM (
  SELECT DISTINCT ON (m.issue_id) m.issue_id, m.session_id, m.created_at
  FROM comments m JOIN sessions s ON s.id = m.session_id
  WHERE m.kind = 'log' AND s.ended_at IS NULL AND m.created_at > now() - interval '24 hours'
  ORDER BY m.issue_id, m.created_at DESC
) c
WHERE i.id = c.issue_id AND i.status = 'doing';
