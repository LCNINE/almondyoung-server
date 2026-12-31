CREATE TABLE "sales_order_refund_waits" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"sales_order_id" uuid NOT NULL,
	"wallet_intent_id" varchar(255) NOT NULL,
	"requested_by" varchar(255) NOT NULL,
	"requested_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_requested_at" timestamp with time zone DEFAULT now() NOT NULL,
	"refund_state" varchar(16) DEFAULT 'unknown' NOT NULL,
	"holds" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"last_error" text,
	"next_check_at" timestamp with time zone DEFAULT now(),
	"outcome" varchar(16),
	"closed_at" timestamp with time zone,
	CONSTRAINT "ck_sales_order_refund_waits_outcome" CHECK ("sales_order_refund_waits"."outcome" IS NULL OR "sales_order_refund_waits"."outcome" IN ('cancelled', 'shipped', 'released', 'not_sent')),
	CONSTRAINT "ck_sales_order_refund_waits_closed" CHECK (("sales_order_refund_waits"."outcome" IS NULL) = ("sales_order_refund_waits"."closed_at" IS NULL))
);
--> statement-breakpoint
ALTER TABLE "sales_order_refund_waits" ADD CONSTRAINT "sales_order_refund_waits_sales_order_id_sales_orders_id_fk" FOREIGN KEY ("sales_order_id") REFERENCES "public"."sales_orders"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "uq_sales_order_refund_waits_open" ON "sales_order_refund_waits" USING btree ("sales_order_id") WHERE "sales_order_refund_waits"."outcome" IS NULL;--> statement-breakpoint
CREATE INDEX "idx_sales_order_refund_waits_due" ON "sales_order_refund_waits" USING btree ("next_check_at") WHERE "sales_order_refund_waits"."next_check_at" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "idx_sales_order_refund_waits_intent" ON "sales_order_refund_waits" USING btree ("wallet_intent_id","requested_at");