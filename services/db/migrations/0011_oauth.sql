-- OAuth sign-in for MCP clients such as claude.ai. An app someone lets in is
-- an api_tokens row like a personal access token, so it is listed and revoked
-- in the same place and picks the workspace the same way. What differs: it is
-- born as a one-time code (token_hash NULL until that is exchanged), its access
-- token expires, and its refresh token changes on every use.
--
-- Only hashes are stored. Same Data API rules as 0001: CAST(x AS t), no colon
-- before a word.

ALTER TABLE api_tokens
  ALTER COLUMN token_hash DROP NOT NULL,
  ADD COLUMN client_id text,
  ADD COLUMN redirect_uri text,
  ADD COLUMN code_challenge text,
  ADD COLUMN code_hash text UNIQUE,
  ADD COLUMN expires_at timestamptz,
  ADD COLUMN refresh_hash text UNIQUE,
  ADD COLUMN refresh_expires_at timestamptz,
  -- The pair before the last refresh, honoured for a moment (see db/src/oauth.rs).
  ADD COLUMN prev_token_hash text UNIQUE,
  ADD COLUMN prev_refresh_hash text UNIQUE,
  ADD COLUMN refreshed_at timestamptz,
  ADD CONSTRAINT api_tokens_kind_check CHECK (
    CASE WHEN client_id IS NULL
      THEN token_hash IS NOT NULL AND code_hash IS NULL AND refresh_hash IS NULL AND expires_at IS NULL
      ELSE redirect_uri IS NOT NULL AND code_challenge IS NOT NULL AND code_hash IS NOT NULL
        AND (token_hash IS NULL) = (expires_at IS NULL)
        AND (token_hash IS NULL) = (refresh_hash IS NULL)
        AND (token_hash IS NULL) = (refresh_expires_at IS NULL)
    END);
