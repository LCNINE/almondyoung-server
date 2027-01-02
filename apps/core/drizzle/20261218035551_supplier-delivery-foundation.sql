CREATE TABLE "supplier_delivery_confirmations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"shipment_id" uuid NOT NULL,
	"dispatch_attempt_id" uuid NOT NULL,
	"actor_id" uuid NOT NULL,
	"evidence" text NOT NULL,
	"confirmed_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "customer_returns" ADD COLUMN "destination_warehouse_id" uuid;--> statement-breakpoint
ALTER TABLE "supplier_delivery_confirmations" ADD CONSTRAINT "supplier_delivery_confirmations_shipment_id_shipments_id_fk" FOREIGN KEY ("shipment_id") REFERENCES "public"."shipments"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_delivery_confirmations" ADD CONSTRAINT "supplier_delivery_confirmations_dispatch_attempt_id_dispatch_attempts_id_fk" FOREIGN KEY ("dispatch_attempt_id") REFERENCES "public"."dispatch_attempts"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "uq_supplier_delivery_confirmations_attempt" ON "supplier_delivery_confirmations" USING btree ("dispatch_attempt_id");--> statement-breakpoint
ALTER TABLE "customer_returns" ADD CONSTRAINT "customer_returns_destination_warehouse_id_warehouses_id_fk" FOREIGN KEY ("destination_warehouse_id") REFERENCES "public"."warehouses"("id") ON DELETE restrict ON UPDATE no action;