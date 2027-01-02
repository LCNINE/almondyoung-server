CREATE TABLE "sku_shelf_changes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"sku_id" uuid NOT NULL,
	"warehouse_id" uuid NOT NULL,
	"from_location_id" uuid,
	"to_location_id" uuid,
	"from_code" varchar(64),
	"to_code" varchar(64),
	"actor_id" uuid,
	"occurred_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "sku_shelf_changes" ADD CONSTRAINT "sku_shelf_changes_sku_id_skus_id_fk" FOREIGN KEY ("sku_id") REFERENCES "public"."skus"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sku_shelf_changes" ADD CONSTRAINT "sku_shelf_changes_warehouse_id_warehouses_id_fk" FOREIGN KEY ("warehouse_id") REFERENCES "public"."warehouses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sku_shelf_changes" ADD CONSTRAINT "sku_shelf_changes_from_location_id_locations_id_fk" FOREIGN KEY ("from_location_id") REFERENCES "public"."locations"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sku_shelf_changes" ADD CONSTRAINT "sku_shelf_changes_to_location_id_locations_id_fk" FOREIGN KEY ("to_location_id") REFERENCES "public"."locations"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ix_sku_shelf_changes_sku_warehouse_time" ON "sku_shelf_changes" USING btree ("sku_id","warehouse_id","occurred_at");