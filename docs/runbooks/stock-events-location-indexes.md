# 재고 변동 선반 인덱스 — 라이브 무중단 적용 런북

마이그레이션 `apps/core/drizzle/20261214073356_add-stock-events-location-time-indexes.sql` 는 선반 최근 변동
조회(`GET /inventory/stocks/location/:locationId/history`)용 인덱스 2개를 `stock_events` 에 더한다.

- `ix_stock_events_from_location_time` (`from_location_id`, `occurred_at`)
- `ix_stock_events_to_location_time` (`to_location_id`, `occurred_at`)

## 왜 런북이 필요한가

`stock_events` 는 입고·적치·이동·출고가 모두 쓰는 원장이다. 일반 `CREATE INDEX` 는 빌드 동안 쓰기를 막아
그 사이 현장 작업이 기다린다. 라이브에서는 `CREATE INDEX CONCURRENTLY` 로 먼저 만들고 정규 마이그레이션을
돌린다. 정규 마이그레이션은 `IF NOT EXISTS` 라 이미 있으면 no-op 이다.

순수 성능용 인덱스라 빌드가 실패해도 재고 쓰기에는 영향이 없다(조회만 느려진다).

## 라이브 적용 순서

core 는 테넌트마다 DB 가 따로다. 테넌트 목록의 **core DB 마다** 1 을 돌린다.

1. CONCURRENTLY 로 선생성 (psql 단문, 트랜잭션 밖):

   ```bash
   psql "$CORE_DATABASE_URL" -c 'CREATE INDEX CONCURRENTLY IF NOT EXISTS "ix_stock_events_from_location_time" ON "stock_events" USING btree ("from_location_id","occurred_at");'
   psql "$CORE_DATABASE_URL" -c 'CREATE INDEX CONCURRENTLY IF NOT EXISTS "ix_stock_events_to_location_time" ON "stock_events" USING btree ("to_location_id","occurred_at");'
   ```

   - `drizzle-kit migrate` 로 실행하지 않는다(트랜잭션 안에서는 CONCURRENTLY 불가).
   - 실패해 `INVALID` 인덱스가 남으면 `DROP INDEX CONCURRENTLY IF EXISTS "<name>";` 뒤 다시 실행한다.

2. 정규 배포 절차의 `db:migrate` — 이미 있으므로 no-op.

3. 순서는 expand 다: migrate 먼저, 그다음 Core 배포. 새 라우트는 인덱스가 없어도 동작하지만 느리다.

## 작은/신규/로컬 DB

1 을 건너뛰어도 된다. `db:migrate` 가 직접 만든다.
