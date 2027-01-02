ALTER TABLE "warehouses" ADD COLUMN "accepts_returns" boolean DEFAULT false NOT NULL;--> statement-breakpoint
UPDATE "warehouses" SET "accepts_returns" = true WHERE "type" = 'domestic' AND "is_sellable" = true;
