CREATE TYPE "public"."cash_receipt_provider" AS ENUM('TOSS', 'HYOSUNG_CMS');--> statement-breakpoint
ALTER TYPE "public"."cash_receipt_status" ADD VALUE 'PENDING' BEFORE 'ISSUED';--> statement-breakpoint
CREATE TABLE "hyosung_cash_receipt_audits" (
	"provider_receipt_id" varchar(20) PRIMARY KEY NOT NULL,
	"receipt_id" uuid,
	"reason" varchar(32) NOT NULL,
	"hyosung_status" varchar(20),
	"hyosung_amount" integer,
	"found_at" timestamp with time zone DEFAULT now() NOT NULL,
	"resolved_at" timestamp with time zone
);
--> statement-breakpoint
DROP INDEX "uq_cash_receipts_active_charge";--> statement-breakpoint
ALTER TABLE "cash_receipts" ADD COLUMN "provider" "cash_receipt_provider" DEFAULT 'TOSS' NOT NULL;--> statement-breakpoint
ALTER TABLE "cash_receipts" ADD COLUMN "provider_receipt_id" varchar(20);--> statement-breakpoint
ALTER TABLE "cash_receipts" ADD COLUMN "supply_amount" integer;--> statement-breakpoint
ALTER TABLE "cash_receipts" ADD COLUMN "vat_amount" integer;--> statement-breakpoint
ALTER TABLE "cash_receipts" ADD COLUMN "replaces_receipt_id" uuid;--> statement-breakpoint
ALTER TABLE "cash_receipts" ADD COLUMN "attention_reason" text;--> statement-breakpoint
ALTER TABLE "cash_receipts" ADD COLUMN "attention_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "cash_receipts" ADD COLUMN "attempt_count" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "cash_receipts" ADD COLUMN "last_attempt_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "cms_members" ADD COLUMN "cash_receipt_number" varchar(20);--> statement-breakpoint
CREATE UNIQUE INDEX "uq_cash_receipts_provider_receipt_id" ON "cash_receipts" USING btree ("provider_receipt_id");--> statement-breakpoint
CREATE INDEX "idx_cash_receipts_attention" ON "cash_receipts" USING btree ("attention_at");--> statement-breakpoint
CREATE UNIQUE INDEX "uq_cash_receipts_active_charge" ON "cash_receipts" USING btree ("charge_id") WHERE "cash_receipts"."status" NOT IN ('CANCELED','FAILED');