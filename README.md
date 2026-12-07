# OSRS Suggestify

A desktop companion app for Old School RuneScape (OSRS) players. It connects to a player's OSRS
account, tracks what activity the player is currently doing, keeps a running timer for that
activity and the whole play session, alerts the player when they have been on one activity too
long or when their self-set session limit is reached, and suggests what to do next — chosen from
the player's history and the content their account has not yet completed.

The app only **notifies and advises**. It never controls the game or forces the player to stop,
and it only reads account information that is publicly or officially available, per OSRS rules.

**Prototype 3** implements the Analyst's Level 3 specification as a
publicly deployed web application. It includes five navigable screens:
Activity Tracker, Profiles, Suggestions, History, and Settings.

The frontend is hosted on AWS Amplify, the backend API runs independently
on AWS Lambda, and application data is stored in Supabase PostgreSQL.

**Live application:**
https://feature-prototyp-tzy4--osrs-suggestify.amplify.app/

## Architecture

OSRS Suggestify uses a three-tier architecture:

- **Frontend — AWS Amplify:** Hosts the public web application using HTML, CSS, and vanilla JavaScript.
- **Backend — AWS Lambda:** Runs the independent Node.js API (`api/lambda.js` and `api/server.js`).
- **Database — Supabase PostgreSQL:** Stores profiles, settings, activities, sessions, activity logs, alerts, suggestions, completed activities, and hidden activities.

### Data flow

1. Users access the application through AWS Amplify.
2. The frontend sends HTTP requests to the AWS Lambda API.
3. AWS Lambda queries or updates Supabase using server-side credentials.
4. The API returns live data to the frontend.

The frontend never accesses Supabase directly. Database credentials remain on the backend.

### Deployment

**Public application:**
https://feature-prototyp-tzy4--osrs-suggestify.amplify.app/

**Backend:** AWS Lambda function `osrs-suggestify-api` in `us-east-2`.

The frontend is deployed automatically from the GitHub branch `feature/prototype-3`. Lambda deployment uses `deploy/package-lambda.sh` to create a ZIP package for upload through the AWS Console.

The project also supports local development using Node.js and Electron. See the Local setup section below.

API documentation: `api/openapi.yaml` and `api/README.md`.

## Screens

OSRS Suggestify includes five navigable screens:

| Screen | Route | Functionality |
| --- | --- | --- |
| Activity Tracker | `#/tracker` | Start/end sessions, track activity time, switch activities, receive popup and sound alerts, snooze or dismiss alerts |
| Profiles | `#/profiles` | Create, select, delete, and restore OSRS profiles |
| Suggestions | `#/suggestions` | View recommended activities, hide suggestions, and mark one-time activities completed |
| History | `#/history` | View past alerts, recorded activities, and completed sessions |
| Settings | `#/settings` | Configure session limits, activity thresholds, snooze duration, and notification sounds |

All five screens use the deployed backend API and live Supabase data.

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


Create a Supabase PostgreSQL project and run these SQL scripts in the Supabase SQL Editor, in order:

1. `db/01_schema.sql` — Creates the initial database tables.
2. `db/02_seed.sql` — Inserts the initial activity and category data.
3. `db/03_level3.sql` — Applies Prototype 3 updates, including hidden activities, soft-deleted profiles, sound preferences, and alert status tracking.

For an existing Prototype 2 database, only the Level 3 migration is needed.

Keep the Supabase service-role key on the backend. Never commit credentials to GitHub or expose them in frontend code.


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
#    db/01_schema.sql, then db/02_seed.sql, then db/03_level3.sql

# 4. Launch the app (Electron + API start together)
npm start

# API only (optional — Electron reuses it if already running)
npm run api

# Smoke-test the API (server must be running)
./tests/smoke.sh
```

`api/.env` is gitignored — never commit real credentials. The service-role key stays on the
backend only.

## Public Demo Instructions

**Application URL:**
https://feature-prototyp-tzy4--osrs-suggestify.amplify.app/

No account registration or login is required to view the application.

1. Open the public URL in a web browser.
2. Navigate to Profiles and select an existing profile or create a new one.
3. Open Activity Tracker, start a session, and select an OSRS activity.
4. Use Suggestions to view recommended activities and hide or complete suggestions.
5. Open History to review recorded sessions, activities, and alerts.
6. Open Settings to configure alert thresholds, snooze duration, and notification sounds.
7. Return to Activity Tracker to test activity switching, timers, and alerts.

The application uses a live AWS Lambda API connected to Supabase PostgreSQL. Changes to profile data and settings are stored in the database.

**Note:** This is a shared demonstration environment. Visitors may encounter existing test profiles and data created by other users.

## Prototype limitations

- **Activity detection is manual.** US-4 (automatic in-game activity detection) has no
  confirmed integration — OSRS provides no official API for current activity. The Activity
  Tracker's activity selector is a documented stand-in for the prototype.
- **Suggestion content is seeded/demo data**, not live WikiSync integration.
- **Settings children are sections within one Settings screen** (Session Time Limit,
  Activity Alert Threshold, Alert Snooze) — flagged for Analyst confirmation vs. the original
  site map's sub-pages.
- **No authentication/RLS** — single-device prototype; the service-role key is server-side only.
- **Public demo security:** The AWS Lambda API is publicly accessible without authentication. Supabase Row Level Security (RLS) is not enabled for this prototype. The application should not be used to store sensitive information.
- **Shared demo data:** Visitors use the same demonstration database. Profiles, sessions, settings, and other records may be changed by other visitors.
- **Deployment workflow:** AWS Amplify automatically deploys frontend changes from GitHub, but backend Lambda changes require a separate ZIP deployment using `deploy/package-lambda.sh`.

## Known technical dependency (unresolved)

**Automatic OSRS activity detection has no confirmed integration.** Candidate approaches
(screen capture / OCR, OS window monitoring, a companion client plugin, or community data
APIs) all require investigation and must be validated against OSRS's rules before use. See
`docs/PRD.md` § Unresolved questions.
