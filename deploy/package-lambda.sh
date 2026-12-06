#!/usr/bin/env bash
# Builds deploy/lambda.zip — the AWS Lambda deployment package for the API.
# Contains: api/ (server.js + lambda.mjs), src/shared/rsn.js (imported by the
# API), a minimal package.json (ESM), and production node_modules.
# Usage: ./deploy/package-lambda.sh   →   deploy/lambda.zip
set -euo pipefail
cd "$(dirname "$0")/.."

STAGE="$(mktemp -d)"
trap 'rm -rf "$STAGE"' EXIT

mkdir -p "$STAGE/api" "$STAGE/src/shared"
cp api/server.js api/lambda.mjs "$STAGE/api/"
cp src/shared/rsn.js "$STAGE/src/shared/"

# Minimal ESM package — installs ONLY the API's runtime dependency.
cat > "$STAGE/package.json" <<'JSON'
{
  "name": "osrs-suggestify-api",
  "version": "0.1.0",
  "type": "module",
  "dependencies": {
    "@supabase/supabase-js": "^2.120.0"
  }
}
JSON

(cd "$STAGE" && npm install --omit=dev --no-audit --no-fund >/dev/null)

mkdir -p deploy
( cd "$STAGE" && zip -qr "$OLDPWD/deploy/lambda.zip" . )
echo "Built deploy/lambda.zip ($(du -h deploy/lambda.zip | cut -f1))"
