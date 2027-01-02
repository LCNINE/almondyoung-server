CREATE TABLE "market_stock_items" (
	"channel" varchar(50) NOT NULL,
	"channel_item_id" varchar(255) NOT NULL,
	"parent_product_id" varchar(255),
	"last_sent_quantity" integer,
	"last_sent_at" timestamp with time zone,
	"resend_requested_at" timestamp with time zone,
	"planned_quantity" integer,
	"planned_cause" varchar(20),
	"planned_at" timestamp with time zone,
	"failure_count" integer DEFAULT 0 NOT NULL,
	"last_error" text,
	"next_attempt_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "market_stock_items_channel_channel_item_id_pk" PRIMARY KEY("channel","channel_item_id")
);
--> statement-breakpoint
CREATE TABLE "market_unsettled_order_lines" (
	"channel" varchar(50) NOT NULL,
	"external_order_id" varchar(255) NOT NULL,
	"channel_item_id" varchar(255) NOT NULL,
	"quantity" integer NOT NULL,
	"first_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "market_unsettled_order_lines_pk" PRIMARY KEY("channel","external_order_id","channel_item_id"),
	CONSTRAINT "market_unsettled_order_lines_quantity_check" CHECK ("market_unsettled_order_lines"."quantity" > 0)
);
--> statement-breakpoint
ALTER TABLE "sync_statuses" ADD COLUMN "caught_up_at" timestamp with time zone;