ALTER TABLE "fulfillment_order_items" ADD COLUMN "allocation_exclude_previous_tier" varchar(16);--> statement-breakpoint
ALTER TABLE "fulfillment_order_items" ADD COLUMN "allocation_exclude_reason" varchar(500);--> statement-breakpoint
ALTER TABLE "fulfillment_order_items" ADD COLUMN "allocation_excluded_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "fulfillment_orders" ADD COLUMN "ship_hold_until" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "fulfillment_orders" ADD COLUMN "ship_hold_reason" varchar(500);--> statement-breakpoint
ALTER TABLE "fulfillment_orders" ADD COLUMN "ship_hold_set_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "fulfillment_order_items" ADD CONSTRAINT "ck_fulfillment_order_items_allocation_exclude_prior_tier" CHECK ("fulfillment_order_items"."allocation_exclude_previous_tier" IS NULL OR ("fulfillment_order_items"."allocation_tier" = 'hold' AND "fulfillment_order_items"."allocation_exclude_previous_tier" IN ('priority', 'normal', 'low', 'hold') AND "fulfillment_order_items"."allocation_excluded_at" IS NOT NULL));