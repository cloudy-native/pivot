-- What the workspace's GitHub app may not read yet, as GitHub's names for the
-- permissions. An app keeps those it was made with, so Settings offers a new one.
--
-- Same Data API rules as 0001: CAST(x AS t), no colon before a word.

ALTER TABLE github_connections ADD COLUMN lacks jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(lacks) = 'array');
