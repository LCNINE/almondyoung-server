ALTER TABLE "sync_statuses" ADD COLUMN "run_started_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "sync_statuses" ADD COLUMN "run_started_by_kind" varchar(10);--> statement-breakpoint
ALTER TABLE "sync_statuses" ADD COLUMN "run_started_by_id" varchar(64);--> statement-breakpoint
ALTER TABLE "sync_statuses" ADD COLUMN "run_started_by_name" varchar(100);