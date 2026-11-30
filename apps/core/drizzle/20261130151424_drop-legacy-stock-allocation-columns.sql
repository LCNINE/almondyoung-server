SET LOCAL lock_timeout = '10s';--> statement-breakpoint
ALTER TABLE "fulfillment_orders" DROP CONSTRAINT "ck_fulfillment_orders_stock_allocation";--> statement-breakpoint
ALTER TABLE "stock_reservations" DROP CONSTRAINT "stock_reservations_fulfillment_order_item_id_fulfillment_order_items_id_fk";
--> statement-breakpoint
DROP INDEX "idx_fulfillment_orders_stock_priority";--> statement-breakpoint
DROP INDEX "idx_stock_reservations_fulfillment_order_item";--> statement-breakpoint
DROP INDEX "idx_stock_reservations_requested_at";--> statement-breakpoint
ALTER TABLE "stock_reservations" ALTER COLUMN "status" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "fulfillment_orders" DROP COLUMN "stock_allocation";--> statement-breakpoint
ALTER TABLE "shipment_lines" DROP COLUMN "demand_requested_at";--> statement-breakpoint
ALTER TABLE "stock_reservations" DROP COLUMN "fulfillment_order_item_id";--> statement-breakpoint
ALTER TABLE "stock_reservations" DROP COLUMN "timeout_at";--> statement-breakpoint
ALTER TABLE "stock_reservations" DROP COLUMN "requested_at";--> statement-breakpoint
ALTER TABLE "stock_reservations" ADD CONSTRAINT "ck_stock_reservations_status_live" CHECK ("stock_reservations"."status" IN ('confirmed', 'released'));