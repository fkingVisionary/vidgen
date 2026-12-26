#!/bin/bash
# One go at the rehearsal of the four-story episode (KI-985): the database's tables, the server, the owner's way
# (journey.ts), and the server ended again. Nothing outside this machine is called and nothing is published.
#
#   REHEARSAL_DIR=<a directory to keep> scripts/rehearsal/run.sh [all|report|<part>]
#
# A later run with the same directory goes on where the last one stopped; REHEARSAL_RESET=1 throws that away, empties
# the rehearsal database and begins again. Before anything is touched begin.ts refuses a word that is no part, a report
# of a directory that keeps no rehearsal, a new directory while the database holds an episode, and a database (the one
# of DATABASE_URL, or of .env) without "rehearsal" in its name.
set -u
cd "$(dirname "$0")/../.." || exit 1
: "${REHEARSAL_DIR:?set it to the directory the run is kept in}"
export REHEARSAL_DIR PORT="${PORT:-3471}" REHEARSAL_AI=scripted REHEARSAL_VOICE=scripted
export BASE="http://127.0.0.1:$PORT"
unset REHEARSAL_PLATFORM # no publishing client at all: the last approval is looked at, never given
export REHEARSAL_RESET="${REHEARSAL_RESET:-}"
WANT="${1:-all}"

node --import tsx scripts/rehearsal/begin.ts "$WANT" || exit 1
mkdir -p "$REHEARSAL_DIR"
[ -f "$REHEARSAL_DIR/journey.json" ] || REHEARSAL_RESET=1 # nothing is lost: the database holds no episode
if curl -s -o /dev/null "$BASE"; then
  echo "Something answers on port $PORT already: end it, or set PORT to another one"
  exit 1
fi
pnpm db:deploy > "$REHEARSAL_DIR/migrate.log" 2>&1 || { tail -5 "$REHEARSAL_DIR/migrate.log"; exit 1; }
[ "$REHEARSAL_RESET" = 1 ] && rm -f "$REHEARSAL_DIR"/journey.json "$REHEARSAL_DIR"/journey.jsonl

node --import tsx scripts/rehearsal/server.ts >> "$REHEARSAL_DIR/server.log" 2>&1 &
SERVER=$!
trap 'kill -TERM $SERVER 2>/dev/null; wait $SERVER 2>/dev/null' EXIT
for _ in $(seq 1 150); do
  curl -sf "$BASE/api/health" > /dev/null && break
  kill -0 $SERVER 2>/dev/null || { echo "The server did not start:"; tail -20 "$REHEARSAL_DIR/server.log"; exit 1; }
  sleep 2
done
node --import tsx scripts/rehearsal/journey.ts "$WANT"
