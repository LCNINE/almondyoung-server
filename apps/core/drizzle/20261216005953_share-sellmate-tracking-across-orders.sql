DROP INDEX "uq_sellmate_waybills_tracking";--> statement-breakpoint
CREATE UNIQUE INDEX "uq_sellmate_waybills_tracking_order" ON "sellmate_waybills" USING btree ("tracking_no","sales_order_id");