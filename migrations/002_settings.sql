-- 002_settings.sql: app-wide settings, such as the host passcode.
-- Values are text; secrets are stored only as salted hashes.

CREATE TABLE settings (
  key         TEXT NOT NULL PRIMARY KEY CHECK (length(key) BETWEEN 1 AND 60),
  value       TEXT NOT NULL,
  updated_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
) STRICT;
