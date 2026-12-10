CREATE TABLE "fact_customer_orders" (
	"sales_channel" varchar(50) NOT NULL,
	"external_order_id" varchar(255) NOT NULL,
	"order_id" varchar(255) NOT NULL,
	"customer_id" varchar(255),
	"wallet_intent_id" varchar(255),
	"original_amount" bigint NOT NULL,
	"ordered_at" timestamp NOT NULL,
	"cancelled_at" timestamp,
	"created_at" timestamp DEFAULT now(),
	CONSTRAINT "fact_customer_orders_sales_channel_external_order_id_pk" PRIMARY KEY("sales_channel","external_order_id")
);
--> statement-breakpoint
CREATE TABLE "fact_wallet_refunds" (
	"refund_id" varchar(255) PRIMARY KEY NOT NULL,
	"intent_id" varchar(255) NOT NULL,
	"user_id" varchar(255),
	"amount" bigint NOT NULL,
	"occurred_at" timestamp NOT NULL,
	"created_at" timestamp DEFAULT now()
);
--> statement-breakpoint
CREATE INDEX "idx_fact_customer_orders_customer" ON "fact_customer_orders" USING btree ("customer_id");--> statement-breakpoint
CREATE INDEX "idx_fact_customer_orders_intent" ON "fact_customer_orders" USING btree ("wallet_intent_id");--> statement-breakpoint
CREATE INDEX "idx_fact_customer_orders_order" ON "fact_customer_orders" USING btree ("order_id");--> statement-breakpoint
CREATE INDEX "idx_fact_wallet_refunds_intent" ON "fact_wallet_refunds" USING btree ("intent_id");