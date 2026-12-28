CREATE TABLE "stock_event_details" (
	"event_id" uuid PRIMARY KEY NOT NULL,
	"unit_cost" integer,
	"supplier_id" uuid,
	"memo" varchar(255),
	"in_progress" boolean DEFAULT false NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "stock_event_edits" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"event_id" uuid NOT NULL,
	"kind" varchar(8) NOT NULL,
	"work" varchar(32) NOT NULL,
	"actor_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"warehouse_id_before" uuid,
	"warehouse_id_after" uuid,
	"supplier_id_before" uuid,
	"supplier_id_after" uuid,
	"quantity_before" integer NOT NULL,
	"quantity_after" integer NOT NULL,
	"unit_cost_before" integer,
	"unit_cost_after" integer,
	"stock_qty_before" integer,
	"stock_qty_after" integer,
	CONSTRAINT "ck_stock_event_edits_kind" CHECK ("stock_event_edits"."kind" in ('edit','delete'))
);
--> statement-breakpoint
CREATE TABLE "stock_event_notes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"event_id" uuid NOT NULL,
	"memo" varchar(255) NOT NULL,
	"actor_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "stock_events" ADD COLUMN "corrects_event_id" uuid;--> statement-breakpoint
ALTER TABLE "stock_event_details" ADD CONSTRAINT "stock_event_details_event_id_stock_events_id_fk" FOREIGN KEY ("event_id") REFERENCES "public"."stock_events"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_event_details" ADD CONSTRAINT "stock_event_details_supplier_id_suppliers_id_fk" FOREIGN KEY ("supplier_id") REFERENCES "public"."suppliers"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_event_edits" ADD CONSTRAINT "stock_event_edits_event_id_stock_events_id_fk" FOREIGN KEY ("event_id") REFERENCES "public"."stock_events"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_event_edits" ADD CONSTRAINT "stock_event_edits_warehouse_id_before_warehouses_id_fk" FOREIGN KEY ("warehouse_id_before") REFERENCES "public"."warehouses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_event_edits" ADD CONSTRAINT "stock_event_edits_warehouse_id_after_warehouses_id_fk" FOREIGN KEY ("warehouse_id_after") REFERENCES "public"."warehouses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_event_edits" ADD CONSTRAINT "stock_event_edits_supplier_id_before_suppliers_id_fk" FOREIGN KEY ("supplier_id_before") REFERENCES "public"."suppliers"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_event_edits" ADD CONSTRAINT "stock_event_edits_supplier_id_after_suppliers_id_fk" FOREIGN KEY ("supplier_id_after") REFERENCES "public"."suppliers"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_event_notes" ADD CONSTRAINT "stock_event_notes_event_id_stock_events_id_fk" FOREIGN KEY ("event_id") REFERENCES "public"."stock_events"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ix_stock_event_edits_kind_time" ON "stock_event_edits" USING btree ("kind","created_at");--> statement-breakpoint
CREATE INDEX "ix_stock_event_edits_event" ON "stock_event_edits" USING btree ("event_id","created_at");--> statement-breakpoint
CREATE INDEX "ix_stock_event_notes_event" ON "stock_event_notes" USING btree ("event_id");--> statement-breakpoint
CREATE INDEX "ix_stock_events_corrects" ON "stock_events" USING btree ("corrects_event_id") WHERE "stock_events"."corrects_event_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "ix_stock_events_occurred" ON "stock_events" USING btree ("occurred_at");--> statement-breakpoint
CREATE INDEX "ix_stock_events_recorded" ON "stock_events" USING btree ("recorded_at");