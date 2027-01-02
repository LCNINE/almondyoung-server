CREATE TABLE "ledger_queries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" varchar(255) NOT NULL,
	"question" text NOT NULL,
	"status" varchar(10) NOT NULL,
	"spec" jsonb,
	"detail" text,
	"model" varchar(64),
	"retry_of" uuid,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "idx_ledger_queries_user_created" ON "ledger_queries" USING btree ("user_id","created_at");