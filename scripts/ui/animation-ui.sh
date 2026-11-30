#!/bin/sh
# Browser QA of the Animation page, the Channel page and the channel list,
# every provider MOCK and a scripted model (nothing is paid, no key is read,
# no picture is generated, no render is started): builds the dashboard, seeds a throwaway database
# (scripts/ui/animation-fixture.ts), serves it with the job worker, and
# clicks through the pages at 1280, 412 and 360 px (scripts/ui/animation-ui.mjs).
# Needs PostgreSQL (DATABASE_URL, from .env if present), psql, and Playwright
# with Chromium (PLAYWRIGHT_MODULE, or a global install). Screenshots and the
# server log go to ANIMATION_UI_OUT.
#
#   sh scripts/ui/animation-ui.sh                            # build, seed, check
#   ANIMATION_UI_SKIP_BUILD=1 sh scripts/ui/animation-ui.sh # reuse apps/web/dist
set -eu
cd "$(dirname "$0")/../.."
if [ -f .env ]; then set -a; . ./.env; set +a; fi
DB="${ANIMATION_UI_DB:-docengine_animation_ui}"
# It is dropped and created again: only a throwaway database (the fixture refuses others too).
case "$DB" in
  *ui*) ;;
  *) echo "[animation-ui] ANIMATION_UI_DB must name a throwaway database (its name contains \"ui\"): $DB"; exit 1 ;;
esac
URL="${DATABASE_URL%/*}/$DB"
PORT="${ANIMATION_UI_PORT:-3104}"
OUT="${ANIMATION_UI_OUT:-${TMPDIR:-/tmp}/animation-ui}"
mkdir -p "$OUT"

if [ "${ANIMATION_UI_SKIP_BUILD:-}" != 1 ]; then
  echo "[animation-ui] building the dashboard"
  pnpm --filter @docengine/web build > "$OUT/build.log" 2>&1 || { cat "$OUT/build.log"; exit 1; }
fi

echo "[animation-ui] seeding $DB"
PGOPTIONS="-c client_min_messages=warning" psql "$DATABASE_URL" -q -c "DROP DATABASE IF EXISTS $DB" -c "CREATE DATABASE $DB" > /dev/null
(cd packages/database && DATABASE_URL="$URL" ./node_modules/.bin/prisma migrate deploy > "$OUT/migrate.log" 2>&1) || { cat "$OUT/migrate.log"; exit 1; }

UI_DATABASE_URL="$URL" PORT="$PORT" ./node_modules/.bin/tsx scripts/ui/animation-fixture.ts > "$OUT/server.log" 2>&1 &
SERVER=$!
trap 'kill $SERVER 2> /dev/null || true' EXIT INT TERM
i=0
until grep -q '^READY ' "$OUT/server.log"; do
  i=$((i + 1))
  if [ $i -gt 600 ] || ! kill -0 $SERVER 2> /dev/null; then
    echo "[animation-ui] the fixture did not start:"
    cat "$OUT/server.log"
    exit 1
  fi
  sleep 0.5
done
FIXTURE=$(grep '^READY ' "$OUT/server.log" | head -1 | cut -c7-)
echo "[animation-ui] fixture $FIXTURE"

BASE="http://127.0.0.1:$PORT" FIXTURE="$FIXTURE" OUT="$OUT" node scripts/ui/animation-ui.mjs
