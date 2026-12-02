CREATE TABLE "manual_order_input_batches" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"vendor_id" uuid NOT NULL,
	"file_name" varchar(255) NOT NULL,
	"total_count" integer NOT NULL,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "manual_order_product_matches" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"vendor_id" uuid NOT NULL,
	"source_name" varchar(255) NOT NULL,
	"source_option" varchar(255) DEFAULT '' NOT NULL,
	"variant_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_manual_order_product_matches_source" UNIQUE("vendor_id","source_name","source_option")
);
--> statement-breakpoint
CREATE TABLE "manual_order_vendor_categories" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" varchar(50) NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "manual_order_vendor_categories_name_unique" UNIQUE("name")
);
--> statement-breakpoint
CREATE TABLE "manual_order_vendors" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" varchar(100) NOT NULL,
	"category_id" uuid,
	"site" varchar(32) DEFAULT 'etc' NOT NULL,
	"site_url" varchar(500) DEFAULT '' NOT NULL,
	"code" varchar(50) DEFAULT '' NOT NULL,
	"fee_rate" numeric(5, 2) DEFAULT 0 NOT NULL,
	"login_id" varchar(100) DEFAULT '' NOT NULL,
	"memo" text DEFAULT '' NOT NULL,
	"column_mapping" jsonb,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "manual_order_vendors_name_unique" UNIQUE("name")
);
--> statement-breakpoint
ALTER TABLE "sales_orders" ADD COLUMN "manual_vendor_id" uuid;--> statement-breakpoint
ALTER TABLE "sales_orders" ADD COLUMN "manual_input_batch_id" uuid;--> statement-breakpoint
ALTER TABLE "manual_order_input_batches" ADD CONSTRAINT "manual_order_input_batches_vendor_id_manual_order_vendors_id_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."manual_order_vendors"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "manual_order_product_matches" ADD CONSTRAINT "manual_order_product_matches_vendor_id_manual_order_vendors_id_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."manual_order_vendors"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "manual_order_vendors" ADD CONSTRAINT "manual_order_vendors_category_id_manual_order_vendor_categories_id_fk" FOREIGN KEY ("category_id") REFERENCES "public"."manual_order_vendor_categories"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_manual_order_input_batches_created_at" ON "manual_order_input_batches" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "idx_manual_order_vendors_category" ON "manual_order_vendors" USING btree ("category_id");--> statement-breakpoint
ALTER TABLE "sales_orders" ADD CONSTRAINT "sales_orders_manual_vendor_id_manual_order_vendors_id_fk" FOREIGN KEY ("manual_vendor_id") REFERENCES "public"."manual_order_vendors"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sales_orders" ADD CONSTRAINT "sales_orders_manual_input_batch_id_manual_order_input_batches_id_fk" FOREIGN KEY ("manual_input_batch_id") REFERENCES "public"."manual_order_input_batches"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_sales_orders_created_at" ON "sales_orders" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "idx_sales_orders_manual_vendor" ON "sales_orders" USING btree ("manual_vendor_id");--> statement-breakpoint
CREATE INDEX "idx_sales_orders_manual_input_batch" ON "sales_orders" USING btree ("manual_input_batch_id");