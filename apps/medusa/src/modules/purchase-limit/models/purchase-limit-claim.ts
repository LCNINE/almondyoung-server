import { model } from '@medusajs/framework/utils';

const PurchaseLimitClaim = model
  .define(
    { name: 'PurchaseLimitClaim', tableName: 'purchase_limit_claim' },
    {
      id: model.id().primaryKey(),
      almond_user_id: model.text().nullable(),
      master_id: model.text(),
      cart_id: model.text().nullable(),
      order_id: model.text().nullable(),
      attempt_id: model.text().nullable(),
      quantity: model.number(),
      status: model.enum(['RESERVED', 'CONFIRMED', 'RELEASED']),
      confirmed_at: model.dateTime().nullable(),
      released_at: model.dateTime().nullable(),
      release_reason: model.enum(['order_canceled', 'order_creation_failed', 'operator_verified_failure']).nullable(),
    },
  )
  .checks([
    { name: 'ck_purchase_limit_quantity', expression: 'quantity > 0' },
    {
      name: 'ck_purchase_limit_identifiers',
      expression: `master_id ~ '[^[:space:]]'
        AND (almond_user_id IS NULL OR almond_user_id ~ '[^[:space:]]')
        AND (cart_id IS NULL OR cart_id ~ '[^[:space:]]')
        AND (order_id IS NULL OR order_id ~ '[^[:space:]]')
        AND (attempt_id IS NULL OR attempt_id ~ '[^[:space:]]')
        AND (cart_id IS NOT NULL OR order_id IS NOT NULL)`,
    },
    {
      name: 'ck_purchase_limit_state',
      expression: `(status = 'RESERVED' AND cart_id IS NOT NULL AND attempt_id IS NOT NULL
          AND order_id IS NULL AND confirmed_at IS NULL AND released_at IS NULL AND release_reason IS NULL)
        OR (status = 'CONFIRMED' AND order_id IS NOT NULL AND confirmed_at IS NOT NULL
          AND released_at IS NULL AND release_reason IS NULL)
        OR (status = 'RELEASED' AND released_at IS NOT NULL AND release_reason IS NOT NULL
          AND (release_reason <> 'order_canceled' OR order_id IS NOT NULL)
          AND (confirmed_at IS NULL OR order_id IS NOT NULL))`,
    },
  ])
  .indexes([
    {
      name: 'uq_purchase_limit_cart_attempt_master',
      on: ['cart_id', 'attempt_id', 'master_id'],
      unique: true,
      where: 'cart_id IS NOT NULL AND attempt_id IS NOT NULL',
    },
    {
      name: 'uq_purchase_limit_active_cart_master',
      on: ['cart_id', 'master_id'],
      unique: true,
      where: "cart_id IS NOT NULL AND status IN ('RESERVED','CONFIRMED')",
    },
    {
      name: 'uq_purchase_limit_order_master',
      on: ['order_id', 'master_id'],
      unique: true,
      where: 'order_id IS NOT NULL',
    },
    {
      // DML에서 지원하지 않는 INCLUDE (quantity)는 마이그레이션에서 추가한다.
      name: 'idx_purchase_limit_active_user_master',
      on: ['almond_user_id', 'master_id'],
      where: "almond_user_id IS NOT NULL AND status IN ('RESERVED','CONFIRMED')",
    },
    {
      name: 'idx_purchase_limit_cart',
      on: ['cart_id'],
      where: 'cart_id IS NOT NULL',
    },
    {
      name: 'idx_purchase_limit_reserved_age',
      on: ['created_at', 'cart_id'],
      where: "status = 'RESERVED'",
    },
  ]);

export default PurchaseLimitClaim;
