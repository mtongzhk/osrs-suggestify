# OSRS Suggestify — Local Backend API

Node.js HTTP server that sits between the Electron renderer and Supabase.
The renderer **never** talks to Supabase directly — all persistence flows
through this API. Bound to `127.0.0.1` only; it is not reachable from the
network.

## Requirements

- Node.js 20+
- A Supabase project with `db/01_schema.sql` and `db/02_seed.sql` applied
- Supabase **service-role key** (server-side only — never ship it to the
  renderer or commit it)

## Setup

```bash
# 1. Install dependencies (from repo root)
npm install

# 2. Configure environment
cp api/.env.example api/.env
# edit api/.env — set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY
# (Supabase Dashboard → Project Settings → API)

# 3. Run the API
npm run api
# or: node api/server.js
```

The server listens on `http://127.0.0.1:8787` (override with `API_PORT`).

## Endpoints

Full contract in [`openapi.yaml`](./openapi.yaml). Summary:

| Method | Path | Purpose |
| --- | --- | --- |
| GET | `/api/health` | Health check |
| GET | `/api/profiles` | List profiles + settings |
| POST | `/api/profiles` | Create profile linked to a game account (US-1) |
| GET | `/api/profiles/:id` | Get one profile + settings |
| POST | `/api/profiles/:id/select` | Switch selected profile (US-2) |
| PUT | `/api/profiles/:id/settings` | Update session limit / activity threshold / snooze / alert method (US-12) |
| GET | `/api/profiles/:id/state` | Open session + current activity log |
| GET | `/api/profiles/:id/alerts` | Alerts for a profile |
| POST | `/api/alerts/:id/snooze` | Snooze (unlimited, US-9) |
| GET | `/api/profiles/:id/suggestions` | Suggestions with reasons (US-10/11) |
| POST | `/api/profiles/:id/evaluate` | Create threshold/session-limit alerts (US-5/US-8); idempotent |
| GET | `/api/categories` | Activity categories |
| GET | `/api/activities?category_id=` | Activities (read-only wiki data) |
| POST | `/api/sessions/start` | Start a session |
| POST | `/api/sessions/:id/end` | End a session |
| POST | `/api/activity-logs/start` | Start activity log (**manual** — temporary stand-in for auto-detection US-4) |
| POST | `/api/activity-logs/:id/end` | End activity log |
| POST | `/api/completed-activities` | Mark one-time activity completed |

## Smoke test

With the API running and `api/.env` configured:

```bash
./tests/smoke.sh
```

Requires `curl` and `node`. Override the base URL with
`API_BASE=http://127.0.0.1:8787 ./tests/smoke.sh`.

## Notes

- **Prototype limitation:** `POST /api/activity-logs/start` is a manual
  activity selector. Automatic in-game activity detection (US-4 / feature
  2.1) remains unresolved per the Level 2 spec — see `docs/PRD.md` §8 Q1.
- The seed data uses fixed UUIDs; see `db/02_seed.sql` for the IDs used in
  smoke tests.
- Errors use a consistent shape: `{"error": {"code", "message", "details?"}}`.
