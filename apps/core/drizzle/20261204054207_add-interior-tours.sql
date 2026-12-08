CREATE TABLE "interior_tour_categories" (
	"id" uuid PRIMARY KEY NOT NULL,
	"name" varchar(50) NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "interior_tours" (
	"id" uuid PRIMARY KEY NOT NULL,
	"name" varchar(100) NOT NULL,
	"category_id" uuid NOT NULL,
	"photo_file_ids" uuid[] NOT NULL,
	"model_file_id" uuid,
	"model_file_name" varchar(255),
	"model_size_bytes" integer,
	"contact_name" varchar(50),
	"contact_phone" varchar(20),
	"is_published" boolean DEFAULT true NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"updated_by" uuid
);
--> statement-breakpoint
ALTER TABLE "interior_tours" ADD CONSTRAINT "interior_tours_category_id_interior_tour_categories_id_fk" FOREIGN KEY ("category_id") REFERENCES "public"."interior_tour_categories"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "uq_interior_tour_categories_name" ON "interior_tour_categories" USING btree ("name");--> statement-breakpoint
CREATE INDEX "idx_interior_tours_sort" ON "interior_tours" USING btree ("sort_order","created_at");--> statement-breakpoint
CREATE INDEX "idx_interior_tours_category" ON "interior_tours" USING btree ("category_id");