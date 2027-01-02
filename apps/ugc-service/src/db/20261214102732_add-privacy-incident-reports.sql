CREATE TABLE "privacy_incident_report_images" (
	"id" uuid PRIMARY KEY NOT NULL,
	"report_id" uuid NOT NULL,
	"file_id" uuid NOT NULL,
	"sort_order" smallint NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "privacy_incident_reports" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid,
	"name" varchar(50) NOT NULL,
	"phone_number" varchar(20) NOT NULL,
	"damage_description" text,
	"consented_at" timestamp NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "privacy_incident_report_images" ADD CONSTRAINT "privacy_incident_report_images_report_id_privacy_incident_reports_id_fk" FOREIGN KEY ("report_id") REFERENCES "public"."privacy_incident_reports"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "privacy_incident_report_images_report_sort_unique" ON "privacy_incident_report_images" USING btree ("report_id","sort_order");--> statement-breakpoint
CREATE UNIQUE INDEX "privacy_incident_report_images_file_id_unique" ON "privacy_incident_report_images" USING btree ("file_id");--> statement-breakpoint
CREATE INDEX "privacy_incident_reports_phone_number" ON "privacy_incident_reports" USING btree ("phone_number");--> statement-breakpoint
CREATE INDEX "privacy_incident_reports_created_at" ON "privacy_incident_reports" USING btree ("created_at");