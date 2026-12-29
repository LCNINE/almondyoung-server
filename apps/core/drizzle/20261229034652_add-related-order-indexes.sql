CREATE INDEX "idx_sales_orders_related_customer" ON "sales_orders" USING btree ("customer_id") WHERE "sales_orders"."customer_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "idx_sales_orders_related_phone" ON "sales_orders" USING btree ((
  CASE WHEN length(regexp_replace(coalesce("customer_phone", ''), '\D', '', 'g')) >= 9
        AND coalesce("customer_phone", '') NOT LIKE '%*%'
        AND regexp_replace("customer_phone", '\D', '', 'g') NOT LIKE '050%'
        AND regexp_replace("customer_phone", '\D', '', 'g') !~ '(\d)\1{7}$'
       THEN regexp_replace("customer_phone", '\D', '', 'g') END));