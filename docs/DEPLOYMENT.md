# Deployment — Prototype 3 (AWS)

Target region: **us-east-2 (Ohio)** — the course AWS account is restricted to it.
Lambda Function URLs and Amplify are both available there.

Target architecture:

```
Browser (AWS Amplify static hosting)
   │  fetch() → https://<api>.lambda-url.<region>.on.aws/api/*
   ▼
AWS Lambda (api/lambda.mjs)  ── @supabase/supabase-js (service-role key in env vars)
   ▼
Supabase Postgres
```

The same `api/server.js` code serves both runtimes: `dispatchRequest()` is shared;
`node:http` listens locally, `api/lambda.mjs` adapts Lambda events (payload formats
2.0 and 1.0) to it.

## 1. Database (Supabase)

Apply in the Supabase SQL Editor, in order, on the existing project:

1. `db/01_schema.sql` — only needed on a fresh project (adds explicit grants now)
2. `db/02_seed.sql` — demo data
3. `db/03_level3.sql` — **required for Prototype 3** (hidden_activities,
   profiles.deleted_at, settings.sound_enabled, alerts.status/cleared_at,
   alert_method='popup', grants)

Verify: Table Editor shows 10 tables; `settings.alert_method` values are `popup`;
`profiles` has a `deleted_at` column.

## 2. Lambda API

Prereqs: AWS CLI configured (`aws sts get-caller-identity`), Node 20+.

```bash
# Build the deployment zip (api/ + src/shared/rsn.js + prod node_modules)
./deploy/package-lambda.sh        # → deploy/lambda.zip (~2 MB)

# Create the function (Node.js 20+, arm64 recommended)
aws lambda create-function \
  --function-name osrs-suggestify-api \
  --runtime nodejs20.x \
  --architectures arm64 \
  --role arn:aws:iam::<account>:role/<lambda-exec-role> \
  --handler api/lambda.handler \
  --zip-file fileb://deploy/lambda.zip

# Environment variables — values from api/.env, set via CLI or console
aws lambda update-function-configuration \
  --function-name osrs-suggestify-api \
  --environment "Variables={SUPABASE_URL=...,SUPABASE_SERVICE_ROLE_KEY=...,CORS_ORIGIN=https://<amplify-domain>}"

# Public HTTPS endpoint (no API Gateway needed)
aws lambda create-function-url-config \
  --function-name osrs-suggestify-api \
  --auth-type NONE \
  --cors '{"AllowOrigins":["*"],"AllowMethods":["*"],"AllowHeaders":["content-type"]}'

# Allow public invoke (required when auth-type is NONE)
aws lambda add-permission \
  --function-name osrs-suggestify-api \
  --statement-id FunctionURLAllowPublicAccess \
  --action lambda:InvokeFunctionUrl \
  --principal "*" \
  --function-url-auth-type NONE
```

Notes:
- `CORS_ORIGIN` should be set to the Amplify domain once known (defaults to `*`).
- The Supabase **service-role key lives only in Lambda env vars** — never in the
  frontend bundle or the repo.
- Lambda has no filesystem state; all persistence is Supabase. Cold starts are
  fine for a prototype.
- After code changes: `./deploy/package-lambda.sh && aws lambda update-function-code
  --function-name osrs-suggestify-api --zip-file fileb://deploy/lambda.zip`

### Console / Event Functions UI

The new Lambda "Event Functions" interface is only a console grouping — it does
not change deployment compatibility. Our package is a standard **Node.js zip**:

- Runtime: **Node.js 20.x**, architecture **arm64**
- Handler: **`api/lambda.handler`** (file `api/lambda.mjs`, ESM — supported natively)
- Code upload: choose **"Upload a .zip file"** with `deploy/lambda.zip`
- Do NOT choose container-image or inline-code options

If the Event Functions flow doesn't expose zip upload, use the function's
**Code** tab → **Upload from** → **.zip file**, then set the handler under
**Runtime settings**.

## 3. Frontend (AWS Amplify)

Recommended: **GitHub-connected Amplify app** (auto-deploys on push to `main`).

1. Amplify Console → **Create new app** → **Host web app** → **GitHub** → authorize
   → select `mtongzhk/osrs-suggestify`.
2. Build settings (no build step — static files only):
   - App root: `/`
   - Build command: *none* (or a no-op)
   - Output directory: `src/renderer`
   - Environment variable for the API base URL if the renderer supports one
     (see "Frontend API base URL" below).
3. Alternatively, manual deploy without GitHub connection:
   `npm install -g @aws-amplify/cli && amplify init` then
   `amplify add hosting` → drag-and-drop `src/renderer/` — gives a
   `*.amplifyapp.com` URL immediately.

### Frontend API base URL

`src/renderer/api.js` currently hardcodes `http://127.0.0.1:8787`. For the web build
it must point at the Lambda Function URL. Planned approach (implemented in the
frontend stage): read an optional override from `localStorage`/`?api=` first,
fall back to the deployed URL constant, and keep `127.0.0.1:8787` for local dev.

## 4. Public-exposure protections

The app has **no authentication** (per spec — profile selection is the only
"sign-in"). Because the Function URL is public, the API applies these
server-side protections — none require secrets in the frontend:

- **Service-role key stays server-side** — only Lambda env vars; the browser
  never sees it or talks to Supabase directly.
- **Per-IP rate limiting** — fixed-window buckets: 120 reads/min and
  30 writes/min per IP (`RATE_LIMIT_READ_PER_MIN` /
  `RATE_LIMIT_WRITE_PER_MIN`). `/api/health` exempt. Under Lambda the counters
  are per warm container, so this is *approximate* damping, not a hard quota.
- **CORS origin lock** — set `CORS_ORIGIN` to the Amplify domain; browsers on
  other origins can't call the API (non-browser clients can, hence rate limits).
- **Bounded destructive ops** — profile delete is a *soft* delete (restorable
  from Recently deleted, last 3 kept); there is no hard-delete endpoint. All
  data is fictional demo data.
- **Request size cap** — 1 MB JSON body limit; UUID/RSN/integer validation on
  all inputs.

**Known limitation (documented honestly):** without real auth, a determined
attacker can still extract nothing secret but *can* call write endpoints —
rate limits only slow them down. For this course prototype the data is
fictional and recoverable, which is the accepted residual risk. Do not put
real player data in this database.

## 5. End-to-end check

```bash
API_BASE=https://<function-url>/api ./tests/smoke.sh   # same 8 tests vs Lambda
```

Then open the Amplify URL, create/select a profile, and click through all five
screens.
