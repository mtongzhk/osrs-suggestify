# OSRS Suggestify

A desktop companion app for Old School RuneScape (OSRS) players. It connects to a player's OSRS
account, tracks what activity the player is currently doing, keeps a running timer for that
activity and the whole play session, alerts the player when they have been on one activity too
long or when their self-set session limit is reached, and suggests what to do next — chosen from
the player's history and the content their account has not yet completed.

The app only **notifies and advises**. It never controls the game or forces the player to stop,
and it only reads account information that is publicly or officially available, per OSRS rules.

**Prototype 2** implements the Level 2 specification: four screens (Activity Tracker, Profiles,
Suggestions, Settings) backed by a local Node API and a Supabase Postgres database.

## Architecture

```
Electron renderer (src/renderer)          4 screens, vanilla JS, no build step
        │  fetch() → http://127.0.0.1:8787/api/*
        ▼
Local backend API (api/server.js)          Node, node:http + @supabase/supabase-js
        │  service-role key (server-side only, api/.env)
        ▼
Supabase Postgres                         9 tables: profiles, settings, categories,
                                          activities, completed_activities, sessions,
                                          activity_logs, alerts, suggestions
```

- `npm start` launches Electron **and** spawns the API automatically (reuses an already-running
  API if `npm run api` is active). The API binds to `127.0.0.1:8787` only.
- The Electron main process also runs a 30-second alert-evaluation tick
  (`POST /api/profiles/:id/evaluate`) so threshold/session-limit alerts are created even when
  the window is unfocused.
- The renderer never talks to Supabase directly; all persistence flows through the local API.
- API contract: `api/openapi.yaml`; setup/testing details: `api/README.md`.

## Screens

| Screen | Route | Contents |
| --- | --- | --- |
| Activity Tracker (home) | `#/tracker` | Active profile, session + activity timers, manual activity selector, alert banners with unlimited snooze, session start/end |
| Profiles | `#/profiles` | Create/switch profiles; each profile links to one OSRS account (`game_username` unique) |
| Suggestions | `#/suggestions` | Suggested activities with reasons; completed one-time activities excluded; "Mark completed" for quests |
| Settings | `#/settings` | Session Time Limit, Activity Alert Threshold (default 180 min), Alert Snooze, alert method — per profile |

## Documentation

| File | Contents |
| --- | --- |
| `docs/OSRS_Level1_Specification.pdf` | Analyst's Level 1 specification |
| `docs/OSRS_Suggestify_User_Story_List.pdf` | User story list with accept/reject decisions |
| `docs/PRD.md` | Product requirements document |
| `docs/TASKS.md` | Development tasks mapped to user stories |
| `docs/WORKSPACE_RULES.md` | Naming, branching, commit, PR, and review conventions |
| `docs/screenshots/` | Prototype 2 screenshots + compiled PDF (`osrs-suggestify-prototype-2-screens.pdf`) |
| `api/openapi.yaml` | Local API endpoint contract |
| `api/README.md` | API setup, configuration, and testing instructions |

## Database

`db/01_schema.sql` and `db/02_seed.sql` create and seed all nine tables (3–5 rows each) on a
clean Supabase project. Run them in the Supabase SQL Editor in order. Field names, foreign
keys, and constraints follow the Analyst's Level 2 specification exactly.

## Prerequisites

- **Node.js 20 LTS or later**
- A **Supabase project** (free tier is fine)

## Local setup

```bash
# 1. Install dependencies (downloads the Electron binary)
npm install

# 2. Configure the API — copy the example and fill in your project values
cp api/.env.example api/.env
#    edit api/.env: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY (Project Settings → API)

# 3. Apply the database scripts in the Supabase SQL Editor (once)
#    db/01_schema.sql, then db/02_seed.sql

# 4. Launch the app (Electron + API start together)
npm start

# API only (optional — Electron reuses it if already running)
npm run api

# Smoke-test the API (server must be running)
./tests/smoke.sh
```

`api/.env` is gitignored — never commit real credentials. The service-role key stays on the
backend only.

## Prototype limitations

- **Activity detection is manual.** US-4 (automatic in-game activity detection) has no
  confirmed integration — OSRS provides no official API for current activity. The Activity
  Tracker's activity selector is a documented stand-in for the prototype.
- **Suggestion content is seeded/demo data**, not live WikiSync integration.
- **Settings children are sections within one Settings screen** (Session Time Limit,
  Activity Alert Threshold, Alert Snooze) — flagged for Analyst confirmation vs. the original
  site map's sub-pages.
- **No authentication/RLS** — single-device prototype; the service-role key is server-side only.

## Known technical dependency (unresolved)

**Automatic OSRS activity detection has no confirmed integration.** Candidate approaches
(screen capture / OCR, OS window monitoring, a companion client plugin, or community data
APIs) all require investigation and must be validated against OSRS's rules before use. See
`docs/PRD.md` § Unresolved questions.
