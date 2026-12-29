CREATE TYPE "public"."season_theme_intensity" AS ENUM('low', 'medium', 'high');--> statement-breakpoint
CREATE TYPE "public"."season_theme_kind" AS ENUM('snow');--> statement-breakpoint
CREATE TABLE "season_themes" (
	"id" uuid PRIMARY KEY NOT NULL,
	"kind" "season_theme_kind" NOT NULL,
	"intensity" "season_theme_intensity" DEFAULT 'low' NOT NULL,
	"display_start_at" timestamp NOT NULL,
	"display_end_at" timestamp NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"deleted_at" timestamp,
	"deleted_by" uuid,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	"created_by" uuid,
	"updated_by" uuid
);
--> statement-breakpoint
CREATE INDEX "idx_season_themes_display_period" ON "season_themes" USING btree ("display_start_at","display_end_at");