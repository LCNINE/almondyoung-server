#!/usr/bin/env bash
# 로컬 compose postgres 에서 DB 가 필요한 앱 스펙을 돌린다.
# 파일마다 새 DB 를 만들어 쓰고 지우므로 로컬 앱 DB 는 건드리지 않는다(실제 일은 scripts/test/db-tests.sh).
#
# 사용법: npm run test:core:integration:local                         # core·공용 라이브러리 전체
#         npm run test:wallet:integration:local                       # wallet 전체
#         npm run test:core:integration:local -- receive.integration  # 경로 패턴 지정
# LOCAL_PG 로 접속 URL 을, JEST_WORKERS 로 동시에 돌릴 파일 수(기본 2)를 바꾼다.
set -euo pipefail
cd "$(dirname "$0")/../.."

docker compose up -d postgres
for i in $(seq 1 30); do
  if docker compose exec -T postgres pg_isready -U postgres >/dev/null 2>&1; then
    break
  fi
  [ "$i" -eq 30 ] && { echo "postgres 준비 타임아웃" >&2; exit 1; }
  sleep 1
done

PG_URL="${LOCAL_PG:-postgresql://postgres:postgres@localhost:5432}" scripts/test/db-tests.sh "$@"
