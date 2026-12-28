INSERT INTO "stock_event_edits" (
	"event_id", "kind", "work", "actor_id", "created_at",
	"warehouse_id_before", "warehouse_id_after", "quantity_before", "quantity_after"
)
SELECT
	o."id",
	'delete',
	'이전 취소',
	(
		SELECT l."canceled_by"
		FROM "inbound_work_logs" l
		WHERE l."cancel_event_id" = r."id"
		LIMIT 1
	),
	r."recorded_at",
	coalesce(o."to_warehouse_id", o."from_warehouse_id"),
	coalesce(o."to_warehouse_id", o."from_warehouse_id"),
	o."quantity",
	0
FROM "stock_events" r
INNER JOIN "stock_events" o ON r."reversal_of_event_id" = o."id"
WHERE NOT EXISTS (
	SELECT 1 FROM "stock_event_edits" e WHERE e."event_id" = o."id"
);
