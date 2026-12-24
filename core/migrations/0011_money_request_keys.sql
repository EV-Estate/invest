-- Subscribe and Redeem take a key the client makes for one intent, so a retry of a request
-- whose answer was lost finds the record the first one made instead of buying or redeeming
-- again. The unique index is what decides between two requests racing on two replicas.
--
-- The key lives on the record it created and is kept as long as the record: for good. It is
-- unique per user, and Subscribe and Redeem each have their own. NULL is a request that came
-- without a key (a client older than the field); NULLs never collide.
--
-- Compatible with the running binary: the column is nullable and the old binary neither
-- reads nor writes it. During the rollout a request that lands on an old replica records no
-- key, so its retry is a new request, as it was before; deploy invest-core before the BFF
-- that sends keys.
--
-- The indexes are built inside the migration's transaction, not CONCURRENTLY: replicas run
-- the migrator at boot, one waits on its advisory lock with a live snapshot, and a concurrent
-- build in the other would wait for that snapshot. Writes to the two tables wait for the
-- build, which the timeouts below bound: a build that exceeds them fails the boot and
-- changes nothing. Measure it on a copy of the live data first.
--
-- Rollback: roll back the image only; this schema stays and the old binary runs on it. A key
-- sent while the old binary serves is ignored, so a retry then makes a second subscription
-- or redemption.

SET lock_timeout = '3s';
SET statement_timeout = '30s';

ALTER TABLE subscriptions ADD COLUMN idempotency_key UUID;
ALTER TABLE redemptions ADD COLUMN idempotency_key UUID;

CREATE UNIQUE INDEX subscriptions_user_key_idx ON subscriptions (user_id, idempotency_key);
CREATE UNIQUE INDEX redemptions_user_key_idx ON redemptions (user_id, idempotency_key);

COMMENT ON COLUMN subscriptions.idempotency_key IS 'The client''s key for this Subscribe, unique per user and kept for good; NULL when the request carried none.';
COMMENT ON COLUMN redemptions.idempotency_key IS 'The client''s key for this Redeem, unique per user and kept for good; NULL when the request carried none.';
