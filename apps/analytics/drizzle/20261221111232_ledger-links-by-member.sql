CREATE TABLE "ledger_forgotten_codes" (
	"customer_code" varchar(16) PRIMARY KEY NOT NULL,
	"forgotten_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "ledger_customer_links" DROP CONSTRAINT "ledger_customer_links_user_id_unique";--> statement-breakpoint
-- drizzle-kit 은 옛 기본 키 이름을 몰라 삭제문을 주석으로만 남긴다. 이름은 Postgres 기본 규칙(<표>_pkey)이다.
ALTER TABLE "ledger_customer_links" DROP CONSTRAINT "ledger_customer_links_pkey";--> statement-breakpoint
ALTER TABLE "ledger_customer_links" ADD PRIMARY KEY ("user_id");--> statement-breakpoint
CREATE INDEX "idx_ledger_customer_links_code" ON "ledger_customer_links" USING btree ("customer_code");