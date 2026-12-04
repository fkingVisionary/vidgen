#!/bin/sh
# Release step, run before each deploy goes live (Railway pre-deploy command).
#  1. Apply pending database migrations (safe to re-run; never resets data).
#  2. Seed the demo project and the channels if missing (idempotent; never modifies what exists, only fills in
#     what is missing). It fails only on a defect of the build or the code; a storage problem skips Say What?
#     with a WARNING line (or leaves a note on the fill-in), and the next deploy finishes the job.
set -eu
cd "$(dirname "$0")/.."

echo "[release] applying database migrations"
(cd packages/database && ./node_modules/.bin/prisma migrate deploy)

echo "[release] seeding the demo project and the channels (idempotent)"
node apps/api/dist/seed.js

echo "[release] done"
