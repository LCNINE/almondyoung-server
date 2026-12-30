CREATE TABLE "interior_quote_requests" (
	"id" uuid PRIMARY KEY NOT NULL,
	"customer_id" uuid NOT NULL,
	"contact_id" uuid NOT NULL,
	"tour_ids" uuid[] NOT NULL,
	"likes" text[] NOT NULL,
	"region" varchar(100) NOT NULL,
	"area_m2" double precision,
	"timing" varchar(20) NOT NULL,
	"budget" varchar(20) NOT NULL,
	"note" text,
	"customer_name" varchar(50) NOT NULL,
	"customer_phone" varchar(20) NOT NULL,
	"files" jsonb NOT NULL,
	"share_token" varchar(64) NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "interior_tour_contacts" ADD COLUMN "email" varchar(254);--> statement-breakpoint
ALTER TABLE "interior_quote_requests" ADD CONSTRAINT "interior_quote_requests_contact_id_interior_tour_contacts_id_fk" FOREIGN KEY ("contact_id") REFERENCES "public"."interior_tour_contacts"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "uq_interior_quote_requests_share_token" ON "interior_quote_requests" USING btree ("share_token");--> statement-breakpoint
CREATE INDEX "idx_interior_quote_requests_customer" ON "interior_quote_requests" USING btree ("customer_id","created_at");