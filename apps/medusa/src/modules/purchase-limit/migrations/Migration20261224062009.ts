import { Migration } from '@medusajs/framework/mikro-orm/migrations';

export class Migration20261224062009 extends Migration {
  override async up(): Promise<void> {
    this.addSql(`
      CREATE TABLE IF NOT EXISTS purchase_limit_claim (
        id text PRIMARY KEY,
        almond_user_id text,
        master_id text NOT NULL,
        cart_id text,
        order_id text,
        attempt_id text,
        quantity integer NOT NULL,
        status text NOT NULL CHECK (status IN ('RESERVED', 'CONFIRMED', 'RELEASED')),
        confirmed_at timestamptz,
        released_at timestamptz,
        release_reason text CHECK (release_reason IN ('order_canceled', 'order_creation_failed', 'operator_verified_failure')),
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        deleted_at timestamptz,
        CONSTRAINT ck_purchase_limit_quantity CHECK (quantity > 0),
        CONSTRAINT ck_purchase_limit_identifiers CHECK (
          master_id ~ '[^[:space:]]'
          AND (almond_user_id IS NULL OR almond_user_id ~ '[^[:space:]]')
          AND (cart_id IS NULL OR cart_id ~ '[^[:space:]]')
          AND (order_id IS NULL OR order_id ~ '[^[:space:]]')
          AND (attempt_id IS NULL OR attempt_id ~ '[^[:space:]]')
          AND (cart_id IS NOT NULL OR order_id IS NOT NULL)
        ),
        CONSTRAINT ck_purchase_limit_state CHECK (
          (status = 'RESERVED' AND cart_id IS NOT NULL AND attempt_id IS NOT NULL
            AND order_id IS NULL AND confirmed_at IS NULL AND released_at IS NULL AND release_reason IS NULL)
          OR (status = 'CONFIRMED' AND order_id IS NOT NULL AND confirmed_at IS NOT NULL
            AND released_at IS NULL AND release_reason IS NULL)
          OR (status = 'RELEASED' AND released_at IS NOT NULL AND release_reason IS NOT NULL
            AND (release_reason <> 'order_canceled' OR order_id IS NOT NULL)
            AND (confirmed_at IS NULL OR order_id IS NOT NULL))
        )
      );
    `);
    this.addSql(`
      CREATE UNIQUE INDEX IF NOT EXISTS uq_purchase_limit_cart_attempt_master
      ON purchase_limit_claim (cart_id, attempt_id, master_id)
      WHERE cart_id IS NOT NULL AND attempt_id IS NOT NULL AND deleted_at IS NULL;
    `);
    this.addSql(`
      CREATE UNIQUE INDEX IF NOT EXISTS uq_purchase_limit_active_cart_master
      ON purchase_limit_claim (cart_id, master_id)
      WHERE cart_id IS NOT NULL AND status IN ('RESERVED','CONFIRMED') AND deleted_at IS NULL;
    `);
    this.addSql(`
      CREATE UNIQUE INDEX IF NOT EXISTS uq_purchase_limit_order_master
      ON purchase_limit_claim (order_id, master_id)
      WHERE order_id IS NOT NULL AND deleted_at IS NULL;
    `);
    this.addSql(`
      CREATE INDEX IF NOT EXISTS idx_purchase_limit_active_user_master
      ON purchase_limit_claim (almond_user_id, master_id) INCLUDE (quantity)
      WHERE almond_user_id IS NOT NULL AND status IN ('RESERVED','CONFIRMED') AND deleted_at IS NULL;
    `);
    this.addSql(`
      CREATE INDEX IF NOT EXISTS idx_purchase_limit_cart
      ON purchase_limit_claim (cart_id)
      WHERE cart_id IS NOT NULL AND deleted_at IS NULL;
    `);
    this.addSql(`
      CREATE INDEX IF NOT EXISTS idx_purchase_limit_reserved_age
      ON purchase_limit_claim (created_at, cart_id)
      WHERE status = 'RESERVED' AND deleted_at IS NULL;
    `);
  }
}
