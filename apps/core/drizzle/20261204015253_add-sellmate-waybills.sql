CREATE TABLE "sellmate_waybill_uploads" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"file_name" varchar(255) NOT NULL,
	"uploaded_by" uuid,
	"uploaded_by_name" varchar(100),
	"order_count" integer NOT NULL,
	"waybill_count" integer NOT NULL,
	"error_count" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "sellmate_waybills" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"sales_order_id" uuid NOT NULL,
	"carrier" "carrier" NOT NULL,
	"tracking_no" varchar(128) NOT NULL,
	"upload_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "sellmate_waybills" ADD CONSTRAINT "sellmate_waybills_sales_order_id_sales_orders_id_fk" FOREIGN KEY ("sales_order_id") REFERENCES "public"."sales_orders"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sellmate_waybills" ADD CONSTRAINT "sellmate_waybills_upload_id_sellmate_waybill_uploads_id_fk" FOREIGN KEY ("upload_id") REFERENCES "public"."sellmate_waybill_uploads"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_sellmate_waybills_sales_order" ON "sellmate_waybills" USING btree ("sales_order_id");--> statement-breakpoint
CREATE UNIQUE INDEX "uq_sellmate_waybills_tracking" ON "sellmate_waybills" USING btree ("tracking_no");