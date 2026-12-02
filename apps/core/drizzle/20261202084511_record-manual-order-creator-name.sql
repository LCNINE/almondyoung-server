ALTER TABLE "manual_order_input_batches" ADD COLUMN "created_by_name" varchar(100);--> statement-breakpoint
ALTER TABLE "sales_orders" ADD COLUMN "manual_created_by_name" varchar(100);