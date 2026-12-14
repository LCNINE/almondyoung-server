-- 라이브 무중단 적용: db:migrate 전에 CREATE INDEX CONCURRENTLY 로 선생성하면 아래 IF NOT EXISTS 는
-- no-op 이 된다. 절차는 docs/runbooks/stock-events-location-indexes.md 참고.
CREATE INDEX IF NOT EXISTS "ix_stock_events_from_location_time" ON "stock_events" USING btree ("from_location_id","occurred_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "ix_stock_events_to_location_time" ON "stock_events" USING btree ("to_location_id","occurred_at");
