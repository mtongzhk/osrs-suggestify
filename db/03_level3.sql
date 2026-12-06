-- ============================================================================
-- OSRS Suggestify — Level 3 (Prototype 3) schema migration
-- ============================================================================
-- Apply ONCE on an existing Level 2 database, AFTER db/01_schema.sql and
-- db/02_seed.sql. Supabase SQL Editor → paste entire file → Run.
--
-- Changes (per Analyst's Final Level 3 Specification §3):
--   * NEW table hidden_activities (suggestions the profile hid)
--   * profiles.deleted_at — soft delete; game_username unique only among
--     non-deleted profiles (partial unique index replaces the old constraint)
--   * settings.sound_enabled (boolean, default true); alert_method becomes
--     'popup' only
--   * alerts.status ('active' | 'cleared') + alerts.cleared_at — cleared
--     alerts feed the new History page
--   * Grants repeated so permissions stay reproducible on existing DBs
--
-- NOTE: "alert cleared automatically once handled" is implemented per the
-- spec's [Assumed] rule — flagged for Analyst/Client confirmation.
-- ============================================================================

BEGIN;

-- ---------------------------------------------------------------------------
-- 1. hidden_activities — records that a profile does not want an activity
--    suggested: hide_type 'not_now' (until next session) or 'never'.
--    UNIQUE(profile_id, activity_id) prevents duplicate hide records.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS hidden_activities (
    hidden_id   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    profile_id  UUID NOT NULL REFERENCES profiles (profile_id) ON DELETE CASCADE,
    activity_id UUID NOT NULL REFERENCES activities (activity_id) ON DELETE CASCADE,
    hide_type   TEXT NOT NULL CHECK (hide_type IN ('not_now', 'never')),
    hidden_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (profile_id, activity_id)
);

CREATE INDEX IF NOT EXISTS idx_hidden_profile  ON hidden_activities (profile_id);
CREATE INDEX IF NOT EXISTS idx_hidden_activity ON hidden_activities (activity_id);

-- ---------------------------------------------------------------------------
-- 2. profiles.deleted_at — soft delete. A deleted profile is kept so it can
--    be restored (last 3 only — enforced in application logic, not the DB).
-- ---------------------------------------------------------------------------
ALTER TABLE profiles ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ;

-- game_username must be unique only among NON-deleted profiles.
-- The old table-wide UNIQUE constraint becomes a partial unique index.
ALTER TABLE profiles DROP CONSTRAINT IF EXISTS profiles_game_username_key;
DROP INDEX IF EXISTS profiles_game_username_key;
CREATE UNIQUE INDEX IF NOT EXISTS profiles_game_username_active_key
    ON profiles (game_username)
    WHERE deleted_at IS NULL;

-- ---------------------------------------------------------------------------
-- 3. settings — sound_enabled added; alert_method now means a pop-up
--    notification, so existing values are normalized to 'popup'.
-- ---------------------------------------------------------------------------
ALTER TABLE settings ADD COLUMN IF NOT EXISTS sound_enabled BOOLEAN NOT NULL DEFAULT true;

ALTER TABLE settings DROP CONSTRAINT IF EXISTS settings_alert_method_check;
UPDATE settings SET alert_method = 'popup' WHERE alert_method <> 'popup';
ALTER TABLE settings ADD CONSTRAINT settings_alert_method_check
    CHECK (alert_method = 'popup');

-- ---------------------------------------------------------------------------
-- 4. alerts — status + cleared_at. Cleared alerts are the History page data.
--    Backfill: alerts whose snooze already expired count as handled.
-- ---------------------------------------------------------------------------
ALTER TABLE alerts ADD COLUMN IF NOT EXISTS status     TEXT NOT NULL DEFAULT 'active';
ALTER TABLE alerts ADD COLUMN IF NOT EXISTS cleared_at TIMESTAMPTZ;

ALTER TABLE alerts DROP CONSTRAINT IF EXISTS alerts_status_check;
ALTER TABLE alerts ADD CONSTRAINT alerts_status_check
    CHECK (status IN ('active', 'cleared'));

UPDATE alerts
SET status = 'cleared',
    cleared_at = COALESCE(cleared_at, now())
WHERE snoozed_until IS NOT NULL
  AND snoozed_until < now()
  AND status = 'active';

-- ---------------------------------------------------------------------------
-- 5. Grants — service-role only (API backend). Idempotent.
-- ---------------------------------------------------------------------------
GRANT USAGE ON SCHEMA public TO service_role;
GRANT ALL ON ALL TABLES    IN SCHEMA public TO service_role;
GRANT ALL ON ALL SEQUENCES IN SCHEMA public TO service_role;
GRANT ALL ON hidden_activities TO service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES    TO service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON SEQUENCES TO service_role;

COMMIT;
