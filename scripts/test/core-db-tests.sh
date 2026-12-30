#!/usr/bin/env bash
# DB 가 필요한 core·공용 라이브러리 스펙을 파일마다 새 DB 에서 돌린다. CI 와 로컬이 같은 스크립트를 쓴다.
#
#   PG_URL=postgresql://postgres:postgres@localhost:5432 scripts/test/core-db-tests.sh [패턴] [-- jest 인자]
#
# PG_URL 의 서버에 core_spec_template DB 를 새로 만들어 마이그레이션한다. 다른 DB 는 건드리지 않는다.
# JEST_WORKERS: 동시에 돌릴 파일 수(기본 2 — 개발 PC 메모리에 맞춘 값).
set -euo pipefail
cd "$(dirname "$0")/../.."

PG_URL="${PG_URL:?PG_URL 이 필요합니다 (DB 이름 없이)}"
PATTERN=""
if [ $# -gt 0 ] && [ "$1" != "--" ]; then PATTERN="$1"; shift; fi
if [ "${1:-}" = "--" ]; then shift; fi

mapfile -t FILES < <(git grep -l 'DATABASE_URL' -- \
  'apps/core/src/*.spec.ts' 'libs/events/src/*.spec.ts' 'libs/cron-once/src/*.spec.ts' | grep -E -- "$PATTERN")

export DB_TEMPLATE_URL="$PG_URL/core_spec_template"
node -e '
  const sql = require("postgres")(process.argv[1] + "/postgres", { max: 1, onnotice() {} });
  sql.unsafe("DROP DATABASE IF EXISTS core_spec_template WITH (FORCE)")
    .then(() => sql.unsafe("CREATE DATABASE core_spec_template"))
    .then(() => sql.end());
' "$PG_URL"
DATABASE_URL="$DB_TEMPLATE_URL" npx drizzle-kit migrate --config apps/core/drizzle.config.ts

npx jest --testEnvironment ./scripts/jest/db-per-file-environment.js --maxWorkers="${JEST_WORKERS:-2}" \
  --workerIdleMemoryLimit=1500MB --forceExit \
  "$@" --runTestsByPath "${FILES[@]}"
