-- 003_host_edits.sql (M5): the host can change someone else's submitted order.
-- Set to the time of the host's change; cleared when the person submits again
-- themselves. My order uses it to say "The host changed your order".

ALTER TABLE orders ADD COLUMN edited_by_host_at TEXT;
