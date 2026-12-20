CREATE TABLE "ledger_customer_links" (
	"customer_code" varchar(16) PRIMARY KEY NOT NULL,
	"user_id" varchar(255) NOT NULL,
	"created_at" timestamp DEFAULT now(),
	CONSTRAINT "ledger_customer_links_user_id_unique" UNIQUE("user_id")
);
--> statement-breakpoint
CREATE TABLE "ledger_import_lines" (
	"source_line_no" varchar(64) PRIMARY KEY NOT NULL,
	"customer_code" varchar(16) NOT NULL,
	"order_no" varchar(255) NOT NULL,
	"channel" varchar(20) NOT NULL,
	"ordered_on" date NOT NULL,
	"product_name" text NOT NULL,
	"qty" integer NOT NULL,
	"amount" bigint NOT NULL,
	"order_amount" bigint DEFAULT 0 NOT NULL,
	"first_in_order_product" boolean DEFAULT false NOT NULL,
	"created_at" timestamp DEFAULT now()
);
--> statement-breakpoint
CREATE INDEX "idx_ledger_import_lines_customer" ON "ledger_import_lines" USING btree ("customer_code","ordered_on");--> statement-breakpoint
CREATE VIEW "public"."ledger_lines_v" AS (
  select l.customer_code::text as customer_key, l.channel || ':' || l.order_no as order_key,
         l.product_name, l.channel::text as channel, l.ordered_on, l.qty, l.amount,
         l.order_amount, l.first_in_order_product
  from ledger_import_lines l
  union all
  select x.customer_key, x.order_key, x.product_name, x.channel, x.ordered_on, x.qty, x.amount,
         (sum(x.amount) over (partition by x.order_key))::bigint,
         row_number() over (partition by x.order_key, x.product_name order by x.amount desc, x.item_id) = 1
  from (
    select coalesce(k.customer_code, 'u:' || o.customer_id)::text as customer_key, 'mall:' || o.external_order_id as order_key,
           coalesce(i.product_name, '') as product_name, 'mall' as channel,
           ((o.ordered_at at time zone 'UTC') at time zone 'Asia/Seoul')::date as ordered_on,
           i.quantity as qty, coalesce(i.total_price::bigint, i.unit_price::bigint * i.quantity, 0) as amount, i.id as item_id
    from fact_customer_orders o
    join fact_order_items i on i.sales_channel = o.sales_channel and i.order_key = o.external_order_id
    left join ledger_customer_links k on k.user_id = o.customer_id
    where o.sales_channel = 'medusa' and o.cancelled_at is null and o.customer_id is not null
  ) x
);