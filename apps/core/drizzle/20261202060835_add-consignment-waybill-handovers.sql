CREATE TABLE "consignment_waybill_handover_orders" (
	"handover_id" uuid NOT NULL,
	"sales_order_id" uuid NOT NULL,
	CONSTRAINT "consignment_waybill_handover_orders_handover_id_sales_order_id_pk" PRIMARY KEY("handover_id","sales_order_id")
);
--> statement-breakpoint
CREATE TABLE "consignment_waybill_handovers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"dispatch_attempt_id" uuid NOT NULL,
	"shipment_id" uuid NOT NULL,
	"tracking_no" varchar(64) NOT NULL,
	"handed_over_at" timestamp with time zone NOT NULL,
	"recorded_by" varchar(255) NOT NULL,
	"command_request_id" uuid NOT NULL
);
--> statement-breakpoint
ALTER TABLE "consignment_waybill_handover_orders" ADD CONSTRAINT "consignment_waybill_handover_orders_handover_id_consignment_waybill_handovers_id_fk" FOREIGN KEY ("handover_id") REFERENCES "public"."consignment_waybill_handovers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "consignment_waybill_handover_orders" ADD CONSTRAINT "consignment_waybill_handover_orders_sales_order_id_sales_orders_id_fk" FOREIGN KEY ("sales_order_id") REFERENCES "public"."sales_orders"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "consignment_waybill_handovers" ADD CONSTRAINT "consignment_waybill_handovers_dispatch_attempt_id_dispatch_attempts_id_fk" FOREIGN KEY ("dispatch_attempt_id") REFERENCES "public"."dispatch_attempts"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "consignment_waybill_handovers" ADD CONSTRAINT "consignment_waybill_handovers_shipment_id_shipments_id_fk" FOREIGN KEY ("shipment_id") REFERENCES "public"."shipments"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "consignment_waybill_handovers" ADD CONSTRAINT "consignment_waybill_handovers_command_request_id_fulfillment_command_requests_id_fk" FOREIGN KEY ("command_request_id") REFERENCES "public"."fulfillment_command_requests"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_consignment_waybill_handover_orders_sales_order" ON "consignment_waybill_handover_orders" USING btree ("sales_order_id");--> statement-breakpoint
CREATE INDEX "idx_consignment_waybill_handovers_shipment" ON "consignment_waybill_handovers" USING btree ("shipment_id","handed_over_at","id");--> statement-breakpoint
CREATE INDEX "idx_consignment_waybill_handovers_attempt" ON "consignment_waybill_handovers" USING btree ("dispatch_attempt_id");--> statement-breakpoint
CREATE INDEX "idx_consignment_waybill_handovers_command" ON "consignment_waybill_handovers" USING btree ("command_request_id");