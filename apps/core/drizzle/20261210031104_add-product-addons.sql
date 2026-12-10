ALTER TABLE "product_master_versions" ADD COLUMN "addons" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "product_master_versions" ADD COLUMN "is_addon_only" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "sales_order_lines" ADD COLUMN "addon_group_key" uuid;--> statement-breakpoint
ALTER TABLE "sales_order_lines" ADD COLUMN "addon_of_key" uuid;