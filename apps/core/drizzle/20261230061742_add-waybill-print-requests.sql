CREATE TABLE "waybill_print_requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"shipment_id" uuid NOT NULL,
	"request_key" uuid NOT NULL,
	"requested_by" uuid NOT NULL,
	"requested_at" timestamp with time zone DEFAULT now() NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"last_attempt_by" uuid,
	"last_attempt_at" timestamp with time zone,
	"outcome" varchar(16),
	"closed_by" uuid,
	"closed_at" timestamp with time zone,
	CONSTRAINT "uq_waybill_print_requests_key" UNIQUE("request_key"),
	CONSTRAINT "ck_waybill_print_requests_attempts" CHECK ("waybill_print_requests"."attempts" >= 0),
	CONSTRAINT "ck_waybill_print_requests_outcome" CHECK ("waybill_print_requests"."outcome" IS NULL OR "waybill_print_requests"."outcome" IN ('printed', 'not_printed', 'canceled')),
	CONSTRAINT "ck_waybill_print_requests_closed" CHECK (("waybill_print_requests"."outcome" IS NULL) = ("waybill_print_requests"."closed_at" IS NULL) AND ("waybill_print_requests"."outcome" IS NULL) = ("waybill_print_requests"."closed_by" IS NULL))
);
--> statement-breakpoint
ALTER TABLE "waybill_print_requests" ADD CONSTRAINT "waybill_print_requests_shipment_id_shipments_id_fk" FOREIGN KEY ("shipment_id") REFERENCES "public"."shipments"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "uq_waybill_print_requests_open" ON "waybill_print_requests" USING btree ("shipment_id") WHERE "waybill_print_requests"."outcome" IS NULL;--> statement-breakpoint
CREATE INDEX "idx_waybill_print_requests_shipment" ON "waybill_print_requests" USING btree ("shipment_id","requested_at");