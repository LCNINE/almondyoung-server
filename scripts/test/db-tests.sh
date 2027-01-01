#!/usr/bin/env bash
# DB 가 필요한 앱 스펙을 파일마다 새 DB 에서 돌린다. CI 와 로컬이 같은 스크립트를 쓴다.
#
#   PG_URL=postgresql://postgres:postgres@localhost:5432 scripts/test/db-tests.sh <앱> [패턴] [-- jest 인자]
#
# PG_URL 의 서버에 <앱>_spec_template DB 를 새로 만들어 마이그레이션한다. 다른 DB 는 건드리지 않는다.
# JEST_WORKERS: 동시에 돌릴 파일 수(기본 2 — 개발 PC 메모리에 맞춘 값).
set -euo pipefail
cd "$(dirname "$0")/../.."

APP="${1:?앱 이름이 필요합니다 (core, membership, user-service, wallet)}"
shift
CONFIG="apps/$APP/drizzle.config.ts"
case "$APP" in
  # 공용 라이브러리의 DB 스펙은 core 스키마로 돈다
  core) SPECS=('apps/core/src/*.spec.ts' 'libs/events/src/*.spec.ts' 'libs/cron-once/src/*.spec.ts') ;;
  membership)
    SPECS=('apps/membership/src/*.spec.ts' 'apps/membership/test/*.integration.spec.ts')
    # 해지 E2E 는 표를 전부 비우므로 이 표시가 있어야 돈다. 여기서는 파일마다 새 DB 라 안전하다
    export MEMBERSHIP_CANCELLATION_E2E=1
    ;;
  user-service)
    SPECS=('apps/user-service/src/*.spec.ts')
    CONFIG=apps/user-service/database/drizzle/drizzle.config.ts
    ;;
  wallet) SPECS=('apps/wallet/src/*.spec.ts') ;;
  *) echo "DB 스펙을 돌릴 수 있게 정리된 앱이 아닙니다: $APP (docs/testing/principles.md)" >&2; exit 1 ;;
esac

PG_URL="${PG_URL:?PG_URL 이 필요합니다 (DB 이름 없이)}"
PATTERN=""
if [ $# -gt 0 ] && [ "$1" != "--" ]; then PATTERN="$1"; shift; fi
if [ "${1:-}" = "--" ]; then shift; fi

mapfile -t FILES < <(git grep -l 'DATABASE_URL' -- "${SPECS[@]}" | grep -E -- "$PATTERN")
# 빈 목록을 넘기면 jest 가 저장소의 모든 스펙을 돌린다
[ "${#FILES[@]}" -gt 0 ] || { echo "맞는 DB 스펙이 없습니다: $APP '$PATTERN'" >&2; exit 1; }

TEMPLATE="${APP//-/_}_spec_template"
export DB_TEMPLATE_URL="$PG_URL/$TEMPLATE"
node -e '
  const [url, name] = process.argv.slice(1);
  const sql = require("postgres")(url + "/postgres", { max: 1, onnotice() {} });
  sql.unsafe(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`)
    .then(() => sql.unsafe(`CREATE DATABASE ${name}`))
    .then(() => sql.end());
' "$PG_URL" "$TEMPLATE"
DATABASE_URL="$DB_TEMPLATE_URL" npx drizzle-kit migrate --config "$CONFIG"

npx jest --testEnvironment ./scripts/jest/db-per-file-environment.js --maxWorkers="${JEST_WORKERS:-2}" \
  --workerIdleMemoryLimit=1500MB --forceExit \
  "$@" --runTestsByPath "${FILES[@]}"
