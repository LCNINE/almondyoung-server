CREATE TABLE "allocation_tier_change_effects" (
	"change_id" uuid NOT NULL,
	"shipment_line_id" uuid NOT NULL,
	"shipment_id" uuid NOT NULL,
	"sku_id" uuid NOT NULL,
	"warehouse_id" uuid NOT NULL,
	"from_qty" integer NOT NULL,
	"to_qty" integer NOT NULL,
	CONSTRAINT "allocation_tier_change_effects_change_id_shipment_line_id_pk" PRIMARY KEY("change_id","shipment_line_id"),
	CONSTRAINT "ck_allocation_tier_change_effects_qty" CHECK ("allocation_tier_change_effects"."from_qty" >= 0 AND "allocation_tier_change_effects"."to_qty" >= 0)
);
--> statement-breakpoint
CREATE TABLE "allocation_tier_change_items" (
	"change_id" uuid NOT NULL,
	"fulfillment_order_item_id" uuid NOT NULL,
	"from_tier" varchar(16) NOT NULL,
	"to_tier" varchar(16) NOT NULL,
	CONSTRAINT "allocation_tier_change_items_change_id_fulfillment_order_item_id_pk" PRIMARY KEY("change_id","fulfillment_order_item_id"),
	CONSTRAINT "ck_allocation_tier_change_items_from_tier" CHECK ("allocation_tier_change_items"."from_tier" IN ('priority', 'normal', 'low', 'hold')),
	CONSTRAINT "ck_allocation_tier_change_items_to_tier" CHECK ("allocation_tier_change_items"."to_tier" IN ('priority', 'normal', 'low', 'hold'))
);
--> statement-breakpoint
CREATE TABLE "allocation_tier_changes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"actor_id" uuid NOT NULL,
	"reason" varchar(500) NOT NULL,
	"reason_code" varchar(64),
	"request_channel" varchar(32),
	"cs_case_id" uuid,
	"note" text,
	"idempotency_key" varchar(255) NOT NULL,
	"preview_token" varchar(64) NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_allocation_tier_changes_idempotency" UNIQUE("idempotency_key")
);
--> statement-breakpoint
ALTER TABLE "fulfillment_order_items" ADD COLUMN "allocation_tier" varchar(16) DEFAULT 'normal' NOT NULL;--> statement-breakpoint
ALTER TABLE "shipment_lines" ADD COLUMN "fill_order" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "allocation_tier_change_effects" ADD CONSTRAINT "allocation_tier_change_effects_change_id_allocation_tier_changes_id_fk" FOREIGN KEY ("change_id") REFERENCES "public"."allocation_tier_changes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "allocation_tier_change_effects" ADD CONSTRAINT "allocation_tier_change_effects_shipment_line_id_shipment_lines_id_fk" FOREIGN KEY ("shipment_line_id") REFERENCES "public"."shipment_lines"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "allocation_tier_change_items" ADD CONSTRAINT "allocation_tier_change_items_change_id_allocation_tier_changes_id_fk" FOREIGN KEY ("change_id") REFERENCES "public"."allocation_tier_changes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "allocation_tier_change_items" ADD CONSTRAINT "allocation_tier_change_items_fulfillment_order_item_id_fulfillment_order_items_id_fk" FOREIGN KEY ("fulfillment_order_item_id") REFERENCES "public"."fulfillment_order_items"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_allocation_tier_change_effects_shipment" ON "allocation_tier_change_effects" USING btree ("shipment_id");--> statement-breakpoint
ALTER TABLE "fulfillment_order_items" ADD CONSTRAINT "ck_fulfillment_order_items_allocation_tier" CHECK ("fulfillment_order_items"."allocation_tier" IN ('priority', 'normal', 'low', 'hold'));