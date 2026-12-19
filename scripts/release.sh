#!/bin/sh
# Release step, run before each deploy goes live (Railway pre-deploy command).
# Refuse a customer/owner image mismatch before touching the database. A
# checkout without an image marker still checks the binding in the seed.
set -eu
cd "$(dirname "$0")/.."

case "${STUDIO_KIND:-owner}" in
  owner|customer) ;;
  *) echo "[release] invalid STUDIO_KIND" >&2; exit 1 ;;
esac
if [ -f .studio-kind ] && [ "$(cat .studio-kind)" != "${STUDIO_KIND:-owner}" ]; then
  echo "[release] STUDIO_KIND does not match the built image" >&2
  exit 1
fi

echo "[release] applying database migrations"
(cd packages/database && ./node_modules/.bin/prisma migrate deploy)

echo "[release] checking workspace and applying any owner seeds"
node apps/api/dist/seed.js

echo "[release] done"
