CREATE TYPE "public"."purchase_order_discrepancy_kind" AS ENUM('short', 'over');--> statement-breakpoint
CREATE TYPE "public"."purchase_order_discrepancy_reason" AS ENUM('not_arrived', 'later', 'damaged', 'extra', 'wrong_item');--> statement-breakpoint
CREATE TABLE "purchase_order_inspection_discrepancies" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"inspection_id" uuid NOT NULL,
	"sku_id" uuid NOT NULL,
	"kind" "purchase_order_discrepancy_kind" NOT NULL,
	"reason" "purchase_order_discrepancy_reason" NOT NULL,
	"quantity" integer NOT NULL,
	CONSTRAINT "uq_po_inspection_discrepancies_sku" UNIQUE("inspection_id","sku_id"),
	CONSTRAINT "ck_po_inspection_discrepancies_qty" CHECK ("purchase_order_inspection_discrepancies"."quantity" > 0),
	CONSTRAINT "ck_po_inspection_discrepancies_reason" CHECK (("purchase_order_inspection_discrepancies"."kind" = 'short' AND "purchase_order_inspection_discrepancies"."reason" IN ('not_arrived', 'later', 'damaged')) OR ("purchase_order_inspection_discrepancies"."kind" = 'over' AND "purchase_order_inspection_discrepancies"."reason" IN ('extra', 'wrong_item')))
);
--> statement-breakpoint
CREATE TABLE "purchase_order_inspections" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"po_id" uuid NOT NULL,
	"warehouse_id" uuid NOT NULL,
	"inspected_by" uuid,
	"inspected_at" timestamp with time zone DEFAULT now() NOT NULL,
	"receipt_id" uuid,
	"extra_receipt_id" uuid,
	"supplier_notified_at" timestamp with time zone,
	"supplier_notified_by" uuid
);
--> statement-breakpoint
ALTER TABLE "purchase_order_inspection_discrepancies" ADD CONSTRAINT "purchase_order_inspection_discrepancies_inspection_id_purchase_order_inspections_id_fk" FOREIGN KEY ("inspection_id") REFERENCES "public"."purchase_order_inspections"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchase_order_inspection_discrepancies" ADD CONSTRAINT "purchase_order_inspection_discrepancies_sku_id_skus_id_fk" FOREIGN KEY ("sku_id") REFERENCES "public"."skus"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchase_order_inspections" ADD CONSTRAINT "purchase_order_inspections_po_id_purchase_orders_id_fk" FOREIGN KEY ("po_id") REFERENCES "public"."purchase_orders"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchase_order_inspections" ADD CONSTRAINT "purchase_order_inspections_warehouse_id_warehouses_id_fk" FOREIGN KEY ("warehouse_id") REFERENCES "public"."warehouses"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchase_order_inspections" ADD CONSTRAINT "purchase_order_inspections_receipt_id_inbound_receipts_id_fk" FOREIGN KEY ("receipt_id") REFERENCES "public"."inbound_receipts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchase_order_inspections" ADD CONSTRAINT "purchase_order_inspections_extra_receipt_id_inbound_receipts_id_fk" FOREIGN KEY ("extra_receipt_id") REFERENCES "public"."inbound_receipts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ix_po_inspections_po" ON "purchase_order_inspections" USING btree ("po_id","inspected_at");