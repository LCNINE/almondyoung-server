ALTER TABLE "questions" ADD COLUMN "order_id" varchar(255);--> statement-breakpoint
ALTER TABLE "questions" ADD COLUMN "order_display_id" integer;--> statement-breakpoint
ALTER TABLE "questions" ADD COLUMN "order_line_item_ids" text[] DEFAULT '{}' NOT NULL;--> statement-breakpoint
CREATE INDEX "questions_order_id" ON "questions" USING btree ("order_id");