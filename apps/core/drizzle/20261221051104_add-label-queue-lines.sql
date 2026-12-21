CREATE TABLE "label_queue_lines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"sku_id" uuid NOT NULL,
	"received" boolean NOT NULL,
	"copies" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_label_queue_lines_sku_received" UNIQUE("sku_id","received"),
	CONSTRAINT "ck_label_queue_lines_copies_positive" CHECK ("label_queue_lines"."copies" > 0)
);
--> statement-breakpoint
ALTER TABLE "label_queue_lines" ADD CONSTRAINT "label_queue_lines_sku_id_skus_id_fk" FOREIGN KEY ("sku_id") REFERENCES "public"."skus"("id") ON DELETE cascade ON UPDATE no action;