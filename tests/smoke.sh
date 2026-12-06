#!/usr/bin/env bash
# OSRS Suggestify API smoke test.
# Exercises >=3 GET endpoints and 1 write endpoint against a running API.
# Usage: ./tests/smoke.sh   (API must be running: npm run api)
#        API_BASE=http://127.0.0.1:8787 ./tests/smoke.sh
set -u

API_BASE="${API_BASE:-http://127.0.0.1:8787}"
PROFILE_ID="a0000000-0000-4000-8000-000000000001"   # seeded profile (see db/02_seed.sql)
ALERT_ID="e0000000-0000-4000-8000-000000000002"     # seeded activity_threshold alert

PASS=0; FAIL=0
ok()   { PASS=$((PASS+1)); echo "PASS  $1"; }
bad()  { FAIL=$((FAIL+1)); echo "FAIL  $1"; }

req() { # method path [json-body] -> prints "HTTP_CODE<TAB>body"
  local method="$1" path="$2" body="${3:-}"
  if [ -n "$body" ]; then
    curl -sS -X "$method" -H 'Content-Type: application/json' -d "$body" \
      -w '\n%{http_code}' "$API_BASE$path"
  else
    curl -sS -X "$method" -H 'Content-Type: application/json' \
      -w '\n%{http_code}' "$API_BASE$path"
  fi
}

# assert_json <label> <http-code-tab-body> <expected-code> <node-expr-on-json>
assert_json() {
  local label="$1" raw="$2" want_code="$3" expr="$4"
  local code="${raw##*$'\n'}"
  local body="${raw%$'\n'*}"
  if [ "$code" != "$want_code" ]; then
    bad "$label (HTTP $code, wanted $want_code): $body"
    return
  fi
  if printf '%s' "$body" | node -e "
    let d=''; process.stdin.on('data',c=>d+=c).on('end',()=>{
      try { const j=JSON.parse(d); const r=($expr); process.exit(r?0:1); }
      catch(e){ process.exit(1); }
    });"; then
    ok "$label"
  else
    bad "$label (unexpected body): $body"
  fi
}

echo "Smoke testing $API_BASE ..."

# --- GET endpoints (>=3 required) -------------------------------------------
assert_json "GET /api/health"            "$(req GET /api/health)"            200 "j.ok===true"
assert_json "GET /api/profiles"          "$(req GET /api/profiles)"          200 "Array.isArray(j)&&j.length>=3&&j[0].settings!==undefined"
assert_json "GET /api/categories"        "$(req GET /api/categories)"        200 "Array.isArray(j)&&j.length>=3"
assert_json "GET /api/activities"        "$(req GET /api/activities)"        200 "Array.isArray(j)&&j.length>=5"
assert_json "GET profile state"          "$(req GET /api/profiles/$PROFILE_ID/state)" 200 "j.profile_id==='$PROFILE_ID'&&(j.session===null||j.session.ended_at===null)"
assert_json "GET profile suggestions"    "$(req GET /api/profiles/$PROFILE_ID/suggestions)" 200 "Array.isArray(j)&&j.length>=3&&j[0].reason"
assert_json "GET profile alerts"         "$(req GET /api/profiles/$PROFILE_ID/alerts)" 200 "Array.isArray(j)&&j.length>=3"

# --- write endpoint (>=1 required) ------------------------------------------
# PUT settings with the profile's CURRENT values — exercises the write path
# without changing demo data.
RAW_PROFILE=$(req GET "/api/profiles/$PROFILE_ID")
SETTINGS_JSON=$(printf '%s' "$RAW_PROFILE" | sed '$d' | node -e "
  let d='';process.stdin.on('data',c=>d+=c).on('end',()=>{
    const j=JSON.parse(d); const s=j.settings||{};
    process.stdout.write(JSON.stringify({
      session_limit_minutes: s.session_limit_minutes ?? null,
      activity_threshold_minutes: s.activity_threshold_minutes,
      snooze_minutes: s.snooze_minutes,
      alert_method: s.alert_method,
    }));
  });")
assert_json "PUT settings (write)"       "$(req PUT /api/profiles/$PROFILE_ID/settings "$SETTINGS_JSON")" 200 "j.profile_id==='$PROFILE_ID'&&j.activity_threshold_minutes>0"

echo "----------------------------------------"
echo "Results: $PASS passed, $FAIL failed"
[ "$FAIL" -eq 0 ]
