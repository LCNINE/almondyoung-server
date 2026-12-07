CREATE TABLE "interior_tour_contacts" (
	"id" uuid PRIMARY KEY NOT NULL,
	"name" varchar(50) NOT NULL,
	"phone" varchar(20) NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "interior_tours" ADD COLUMN "contact_id" uuid;--> statement-breakpoint
CREATE UNIQUE INDEX "uq_interior_tour_contacts_phone" ON "interior_tour_contacts" USING btree ("phone");--> statement-breakpoint
ALTER TABLE "interior_tours" ADD CONSTRAINT "interior_tours_contact_id_interior_tour_contacts_id_fk" FOREIGN KEY ("contact_id") REFERENCES "public"."interior_tour_contacts"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
INSERT INTO "interior_tour_contacts" ("id", "name", "phone")
SELECT DISTINCT ON ("contact_phone") gen_random_uuid(), COALESCE(NULLIF("contact_name", ''), "contact_phone"), "contact_phone"
FROM "interior_tours"
WHERE "contact_phone" IS NOT NULL AND "contact_phone" <> ''
ORDER BY "contact_phone", "updated_at" DESC;--> statement-breakpoint
UPDATE "interior_tours" SET "contact_id" = c."id"
FROM "interior_tour_contacts" c
WHERE c."phone" = "interior_tours"."contact_phone";
