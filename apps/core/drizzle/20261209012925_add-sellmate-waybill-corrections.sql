CREATE TYPE "public"."sellmate_waybill_correction_kind" AS ENUM('void', 'restore', 'replace', 'reassign');--> statement-breakpoint
CREATE TABLE "sellmate_waybill_corrections" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"kind" "sellmate_waybill_correction_kind" NOT NULL,
	"waybill_id" uuid NOT NULL,
	"new_waybill_id" uuid,
	"from_sales_order_id" uuid NOT NULL,
	"to_sales_order_id" uuid,
	"from_carrier" "carrier" NOT NULL,
	"from_tracking_no" varchar(128) NOT NULL,
	"to_carrier" "carrier",
	"to_tracking_no" varchar(128),
	"reason" varchar(500) NOT NULL,
	"actor_id" uuid NOT NULL,
	"actor_name" varchar(100),
	"key_hash" char(64) NOT NULL,
	"request_hash" char(64) NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_sellmate_waybill_corrections_actor_key" UNIQUE("actor_id","key_hash"),
	CONSTRAINT "ck_sellmate_waybill_corrections_reason" CHECK (length(btrim("sellmate_waybill_corrections"."reason")) > 0),
	CONSTRAINT "ck_sellmate_waybill_corrections_new_waybill" CHECK ("sellmate_waybill_corrections"."new_waybill_id" IS NULL OR "sellmate_waybill_corrections"."kind" = 'replace')
);
--> statement-breakpoint
ALTER TABLE "sellmate_waybills" ALTER COLUMN "upload_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "sellmate_waybills" ADD COLUMN "voided_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "sellmate_waybills" ADD COLUMN "voided_by" uuid;--> statement-breakpoint
ALTER TABLE "sellmate_waybill_corrections" ADD CONSTRAINT "sellmate_waybill_corrections_waybill_id_sellmate_waybills_id_fk" FOREIGN KEY ("waybill_id") REFERENCES "public"."sellmate_waybills"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sellmate_waybill_corrections" ADD CONSTRAINT "sellmate_waybill_corrections_new_waybill_id_sellmate_waybills_id_fk" FOREIGN KEY ("new_waybill_id") REFERENCES "public"."sellmate_waybills"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sellmate_waybill_corrections" ADD CONSTRAINT "sellmate_waybill_corrections_from_sales_order_id_sales_orders_id_fk" FOREIGN KEY ("from_sales_order_id") REFERENCES "public"."sales_orders"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sellmate_waybill_corrections" ADD CONSTRAINT "sellmate_waybill_corrections_to_sales_order_id_sales_orders_id_fk" FOREIGN KEY ("to_sales_order_id") REFERENCES "public"."sales_orders"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_sellmate_waybill_corrections_waybill" ON "sellmate_waybill_corrections" USING btree ("waybill_id","created_at");--> statement-breakpoint
CREATE INDEX "idx_sellmate_waybill_corrections_from_order" ON "sellmate_waybill_corrections" USING btree ("from_sales_order_id","created_at");--> statement-breakpoint
ALTER TABLE "sellmate_waybills" ADD CONSTRAINT "ck_sellmate_waybills_voided" CHECK (("sellmate_waybills"."voided_at" IS NULL) = ("sellmate_waybills"."voided_by" IS NULL));