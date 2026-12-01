#!/usr/bin/env bash
set -euo pipefail

# Fixed-ID integration fixtures must never run on the caller's application DB.
PROJECT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
cd "$PROJECT_DIR"
TEST_DIR="$(mktemp -d "${TMPDIR:-/tmp}/depot-permissions.XXXXXX")"
export DATABASE_URL="file:$TEST_DIR/test.db"
export NOTIFICATION_SCHEDULER_ENABLED=false
pnpm exec prisma migrate deploy --config db/prisma.config.ts > "$TEST_DIR/migrate.log" 2>&1
node --import tsx --test src/server/organization/permission-matrix-sync.integration.test.ts
printf 'Isolated integration artifacts: %s\n' "$TEST_DIR"
