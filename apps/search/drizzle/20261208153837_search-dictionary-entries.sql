CREATE TYPE "public"."search_dictionary_kind" AS ENUM('one_way', 'group');--> statement-breakpoint
CREATE TYPE "public"."search_dictionary_origin" AS ENUM('human', 'log', 'ai');--> statement-breakpoint
CREATE TYPE "public"."search_dictionary_status" AS ENUM('candidate', 'active', 'rejected');--> statement-breakpoint
CREATE TABLE "search_dictionary_entries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"kind" "search_dictionary_kind" NOT NULL,
	"source_term" text,
	"source_norm" text,
	"terms" text[] NOT NULL,
	"status" "search_dictionary_status" NOT NULL,
	"origin" "search_dictionary_origin" NOT NULL,
	"evidence_count" integer,
	"memo" text,
	"created_by" text,
	"updated_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "search_dictionary_entries_source_norm_uq" ON "search_dictionary_entries" USING btree ("source_norm") WHERE kind = 'one_way';--> statement-breakpoint
CREATE INDEX "search_dictionary_entries_status_idx" ON "search_dictionary_entries" USING btree ("status");