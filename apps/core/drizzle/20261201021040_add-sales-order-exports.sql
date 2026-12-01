CREATE TABLE "sales_order_exports" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"requested_by" uuid NOT NULL,
	"filter" jsonb NOT NULL,
	"scope" varchar(16) NOT NULL,
	"sales_order_ids" uuid[] NOT NULL,
	"sales_order_line_ids" uuid[],
	"order_count" integer NOT NULL,
	"status" varchar(16) DEFAULT 'ready' NOT NULL,
	"downloaded_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ck_sales_order_exports_scope" CHECK ("sales_order_exports"."scope" IN ('filter', 'selected')),
	CONSTRAINT "ck_sales_order_exports_status" CHECK ("sales_order_exports"."status" IN ('ready', 'downloaded'))
);
--> statement-breakpoint
CREATE INDEX "idx_sales_order_exports_requested_by_created_at" ON "sales_order_exports" USING btree ("requested_by","created_at");