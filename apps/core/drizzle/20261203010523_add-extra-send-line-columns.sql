ALTER TABLE "sales_order_lines" ADD COLUMN "extra_send_reason" varchar(16);--> statement-breakpoint
ALTER TABLE "sales_order_lines" ADD COLUMN "resend_of_line_id" uuid;--> statement-breakpoint
ALTER TABLE "sales_order_lines" ADD CONSTRAINT "sales_order_lines_resend_of_line_id_sales_order_lines_id_fk" FOREIGN KEY ("resend_of_line_id") REFERENCES "public"."sales_order_lines"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_sales_order_lines_resend_of" ON "sales_order_lines" USING btree ("resend_of_line_id") WHERE "sales_order_lines"."resend_of_line_id" IS NOT NULL;--> statement-breakpoint
ALTER TABLE "sales_order_lines" ADD CONSTRAINT "ck_sales_order_lines_extra_send" CHECK (
    ("sales_order_lines"."extra_send_reason" IS NULL AND "sales_order_lines"."resend_of_line_id" IS NULL)
    OR ("sales_order_lines"."extra_send_reason" IN ('missing', 'damaged') AND "sales_order_lines"."resend_of_line_id" IS NOT NULL AND "sales_order_lines"."exchange_return_line_id" IS NULL)
    OR ("sales_order_lines"."extra_send_reason" IN ('sample', 'service') AND "sales_order_lines"."resend_of_line_id" IS NULL AND "sales_order_lines"."exchange_return_line_id" IS NULL));