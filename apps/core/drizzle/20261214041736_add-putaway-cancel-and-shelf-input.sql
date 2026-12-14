CREATE TYPE "public"."putaway_shelf_input" AS ENUM('scan', 'typed', 'picked');--> statement-breakpoint
ALTER TABLE "inbound_work_logs" ADD COLUMN "shelf_input" "putaway_shelf_input";--> statement-breakpoint
ALTER TABLE "inbound_work_logs" ADD COLUMN "canceled_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "inbound_work_logs" ADD COLUMN "canceled_by" uuid;--> statement-breakpoint
ALTER TABLE "inbound_work_logs" ADD COLUMN "cancel_event_id" uuid;--> statement-breakpoint
ALTER TABLE "inbound_work_logs" ADD CONSTRAINT "inbound_work_logs_cancel_event_id_stock_events_id_fk" FOREIGN KEY ("cancel_event_id") REFERENCES "public"."stock_events"("id") ON DELETE set null ON UPDATE no action;