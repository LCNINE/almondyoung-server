CREATE TABLE "cs_intakes" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" varchar(128) NOT NULL,
	"idempotency_key" uuid NOT NULL,
	"sales_order_id" uuid NOT NULL,
	"actor_id" uuid NOT NULL,
	"kind" varchar(32) NOT NULL,
	"requested_case_id" uuid,
	"request_hash" varchar(64) NOT NULL,
	"customer_fingerprint" varchar(64) NOT NULL,
	"status" varchar(32) DEFAULT 'pending' NOT NULL,
	"cs_case_id" uuid,
	"business_link_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone,
	CONSTRAINT "ck_cs_intakes_kind" CHECK ("cs_intakes"."kind" IN ('create', 'link_existing')),
	CONSTRAINT "ck_cs_intakes_status" CHECK ("cs_intakes"."status" IN ('pending', 'completed', 'review_required'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX "uq_cs_intakes_tenant_key" ON "cs_intakes" USING btree ("tenant_id","idempotency_key");--> statement-breakpoint
CREATE UNIQUE INDEX "uq_cs_intakes_unresolved_order_kind" ON "cs_intakes" USING btree ("tenant_id","sales_order_id","kind") WHERE "cs_intakes"."status" IN ('pending', 'review_required');--> statement-breakpoint
CREATE INDEX "idx_cs_intakes_order_recent" ON "cs_intakes" USING btree ("tenant_id","sales_order_id","created_at");