-- ============================================================================
-- OSRS Suggestify — Prototype 2 seed data
-- Run AFTER db/01_schema.sql. Designed for a CLEAN Supabase project (empty
-- tables); do not rerun on a populated database.
--
-- Contains 3-5 realistic rows per table (all nine tables) with valid
-- foreign-key relationships. Fixed UUIDs are used so the data is identical
-- on every fresh project; timestamps are relative to now() for realism.
-- ============================================================================

BEGIN;

-- ---------------------------------------------------------------------------
-- profiles (3 rows) — game_username is UNIQUE per the spec.
-- ---------------------------------------------------------------------------
INSERT INTO profiles (profile_id, game_username, display_name, is_selected) VALUES
    ('a0000000-0000-4000-8000-000000000001', 'Aldarin',     'Aldarin',     TRUE),
    ('a0000000-0000-4000-8000-000000000002', 'BushyBeard',  'BushyBeard',  FALSE),
    ('a0000000-0000-4000-8000-000000000003', 'GraniteFist', 'GraniteFist', FALSE);

-- ---------------------------------------------------------------------------
-- settings (3 rows) — exactly one per profile (profile_id UNIQUE).
-- ---------------------------------------------------------------------------
INSERT INTO settings
    (profile_id, session_limit_minutes, activity_threshold_minutes, snooze_minutes, alert_method) VALUES
    ('a0000000-0000-4000-8000-000000000001', 120, 180, 15, 'banner'),
    ('a0000000-0000-4000-8000-000000000002', NULL, 240, 30, 'notification'),
    ('a0000000-0000-4000-8000-000000000003', 180, 180, 10, 'banner+sound');

-- ---------------------------------------------------------------------------
-- categories (3 rows) — Skills & Minigames share one group; Quests are the
-- one-time category (is_one_time = TRUE).
-- ---------------------------------------------------------------------------
INSERT INTO categories (category_id, name, group_label, is_one_time) VALUES
    (1, 'Skills & Minigames', 'Core',    FALSE),
    (2, 'Bosses',             'Endgame', FALSE),
    (3, 'Quests',             'Story',   TRUE);

-- ---------------------------------------------------------------------------
-- activities (5 rows) — read-only OSRS Wiki reference data.
-- ---------------------------------------------------------------------------
INSERT INTO activities (activity_id, category_id, name, wiki_url, description) VALUES
    ('b0000000-0000-4000-8000-000000000001', 1, 'Woodcutting', 'https://oldschool.runescape.wiki/w/Woodcutting',
     'Chopping trees for logs; a core gathering skill.'),
    ('b0000000-0000-4000-8000-000000000002', 1, 'Mining',      'https://oldschool.runescape.wiki/w/Mining',
     'Mining ore and gems; a core gathering skill.'),
    ('b0000000-0000-4000-8000-000000000003', 2, 'Theatre of Blood', 'https://oldschool.runescape.wiki/w/Theatre_of_Blood',
     'High-level group boss; endgame combat content.'),
    ('b0000000-0000-4000-8000-000000000004', 3, 'Cook''s Assistant', 'https://oldschool.runescape.wiki/w/Cook%27s_Assistant',
     'Early-game quest; one-time completion.'),
    ('b0000000-0000-4000-8000-000000000005', 3, 'Dragon Slayer I', 'https://oldschool.runescape.wiki/w/Dragon_Slayer_I',
     'Classic early quest; one-time completion.');

-- ---------------------------------------------------------------------------
-- sessions (3 rows) — s1 is OPEN for the selected profile; s2/s3 are ended.
-- ---------------------------------------------------------------------------
INSERT INTO sessions (session_id, profile_id, started_at, ended_at, total_minutes) VALUES
    ('c0000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-000000000001',
     now() - INTERVAL '4 hours', NULL, 0),
    ('c0000000-0000-4000-8000-000000000002', 'a0000000-0000-4000-8000-000000000001',
     now() - INTERVAL '1 day', now() - INTERVAL '1 day' + INTERVAL '95 minutes', 95),
    ('c0000000-0000-4000-8000-000000000003', 'a0000000-0000-4000-8000-000000000002',
     now() - INTERVAL '2 days', now() - INTERVAL '2 days' + INTERVAL '40 minutes', 40);

-- ---------------------------------------------------------------------------
-- activity_logs (5 rows) — l1 is the OPEN current activity of s1.
-- ---------------------------------------------------------------------------
INSERT INTO activity_logs (log_id, session_id, activity_id, started_at, ended_at, elapsed_minutes) VALUES
    ('d0000000-0000-4000-8000-000000000001', 'c0000000-0000-4000-8000-000000000001',
     'b0000000-0000-4000-8000-000000000002',
     now() - INTERVAL '4 hours', now() - INTERVAL '3 hours', 60),
    ('d0000000-0000-4000-8000-000000000002', 'c0000000-0000-4000-8000-000000000001',
     'b0000000-0000-4000-8000-000000000001',
     now() - INTERVAL '3 hours 10 minutes', NULL, 0),
    ('d0000000-0000-4000-8000-000000000003', 'c0000000-0000-4000-8000-000000000002',
     'b0000000-0000-4000-8000-000000000001',
     now() - INTERVAL '1 day', now() - INTERVAL '1 day' + INTERVAL '60 minutes', 60),
    ('d0000000-0000-4000-8000-000000000004', 'c0000000-0000-4000-8000-000000000002',
     'b0000000-0000-4000-8000-000000000002',
     now() - INTERVAL '1 day' + INTERVAL '60 minutes', now() - INTERVAL '1 day' + INTERVAL '95 minutes', 35),
    ('d0000000-0000-4000-8000-000000000005', 'c0000000-0000-4000-8000-000000000003',
     'b0000000-0000-4000-8000-000000000003',
     now() - INTERVAL '2 days', now() - INTERVAL '2 days' + INTERVAL '40 minutes', 40);

-- ---------------------------------------------------------------------------
-- alerts (3 rows) — one currently snoozed, demonstrating unlimited snooze.
-- ---------------------------------------------------------------------------
INSERT INTO alerts (alert_id, session_id, log_id, alert_type, triggered_at, snooze_count, snoozed_until) VALUES
    ('e0000000-0000-4000-8000-000000000001', 'c0000000-0000-4000-8000-000000000001',
     'd0000000-0000-4000-8000-000000000002', 'activity_threshold',
     now() - INTERVAL '25 minutes', 2, now() + INTERVAL '5 minutes'),
    ('e0000000-0000-4000-8000-000000000002', 'c0000000-0000-4000-8000-000000000001',
     'd0000000-0000-4000-8000-000000000002', 'activity_threshold',
     now() - INTERVAL '10 minutes', 0, NULL),
    ('e0000000-0000-4000-8000-000000000003', 'c0000000-0000-4000-8000-000000000002',
     'd0000000-0000-4000-8000-000000000003', 'session_limit',
     now() - INTERVAL '1 day' + INTERVAL '90 minutes', 1, NULL);

-- ---------------------------------------------------------------------------
-- completed_activities (3 rows) — UNIQUE(profile_id, activity_id) respected.
-- ---------------------------------------------------------------------------
INSERT INTO completed_activities (profile_id, activity_id, completed_at) VALUES
    ('a0000000-0000-4000-8000-000000000001', 'b0000000-0000-4000-8000-000000000004', now() - INTERVAL '30 days'),
    ('a0000000-0000-4000-8000-000000000002', 'b0000000-0000-4000-8000-000000000004', now() - INTERVAL '60 days'),
    ('a0000000-0000-4000-8000-000000000003', 'b0000000-0000-4000-8000-000000000005', now() - INTERVAL '10 days');

-- ---------------------------------------------------------------------------
-- suggestions (4 rows) — reasons are short human-readable explanations (US-11).
-- Completed one-time activities are excluded (Cook's Assistant is completed
-- for profiles 1 and 2, so it is never suggested to them).
-- ---------------------------------------------------------------------------
INSERT INTO suggestions (profile_id, activity_id, alert_id, reason, suggested_at) VALUES
    ('a0000000-0000-4000-8000-000000000001', 'b0000000-0000-4000-8000-000000000003',
     'e0000000-0000-4000-8000-000000000001',
     'No kill count recorded for this boss on your account.', now() - INTERVAL '25 minutes'),
    ('a0000000-0000-4000-8000-000000000001', 'b0000000-0000-4000-8000-000000000005', NULL,
     'One-time quest you have not completed yet.', now() - INTERVAL '25 minutes'),
    ('a0000000-0000-4000-8000-000000000001', 'b0000000-0000-4000-8000-000000000002', NULL,
     'You have not trained this skill recently — good for a varied session.', now() - INTERVAL '25 minutes'),
    ('a0000000-0000-4000-8000-000000000002', 'b0000000-0000-4000-8000-000000000005', NULL,
     'One-time quest you have not completed yet.', now() - INTERVAL '2 hours');

COMMIT;
