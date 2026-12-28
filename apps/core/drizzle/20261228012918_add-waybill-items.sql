CREATE TABLE "sellmate_waybill_items" (
	"waybill_id" uuid NOT NULL,
	"sales_order_line_id" uuid NOT NULL,
	"quantity" integer NOT NULL,
	CONSTRAINT "sellmate_waybill_items_waybill_id_sales_order_line_id_pk" PRIMARY KEY("waybill_id","sales_order_line_id"),
	CONSTRAINT "ck_sellmate_waybill_items_quantity" CHECK ("sellmate_waybill_items"."quantity" > 0)
);
--> statement-breakpoint
ALTER TABLE "sellmate_waybill_items" ADD CONSTRAINT "sellmate_waybill_items_waybill_id_sellmate_waybills_id_fk" FOREIGN KEY ("waybill_id") REFERENCES "public"."sellmate_waybills"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sellmate_waybill_items" ADD CONSTRAINT "sellmate_waybill_items_sales_order_line_id_sales_order_lines_id_fk" FOREIGN KEY ("sales_order_line_id") REFERENCES "public"."sales_order_lines"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_sellmate_waybill_items_line" ON "sellmate_waybill_items" USING btree ("sales_order_line_id");