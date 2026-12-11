import {
  AnyPgColumn,
  boolean,
  check,
  date,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import { idempotencyKeys } from './domain/idempotency/idempotency.schema';

// ─── Enums ───────────────────────────────────────────────────────────────────

export const paymentMethodTypeEnum = pgEnum('payment_method_type', [
  'POINTS',
  'CARD',
  'BANK_TRANSFER',
  'BNPL',
  'TOSS',
  'NICEPAY',
  'TOSS_BILLING',
  'NICEPAY_BILLING',
  'CMS_BATCH',
]);

export const paymentIntentStatusEnum = pgEnum('payment_intent_status', [
  'CREATED',
  'PROCESSING',
  'REQUIRES_ACTION',
  'AWAITING_DEPOSIT',
  'AUTHORIZED',
  'CAPTURED',
  'SUCCEEDED',
  'FAILED',
  'CANCELED',
  'PENDING_SETTLEMENT',
  'PARTIALLY_CAPTURED',
]);

export const chargeOperationEnum = pgEnum('charge_operation', ['AUTHORIZE', 'CAPTURE', 'CANCEL', 'REFUND']);

export const chargeStatusEnum = pgEnum('charge_status', [
  'CREATED',
  'PENDING',
  'SUCCEEDED',
  'FAILED',
  'CANCELED',
  'REFUNDED',
  'REQUIRES_ACTION',
]);

export const refundStatusEnum = pgEnum('refund_status', ['PENDING', 'SUCCEEDED', 'FAILED']);
// 환불을 누가 집행하나. AUTO: wallet 이 provider(PG·포인트 원장)를 부른다. MANUAL: 외부 결제 몫은 PG 를 부르지 않고
// 송금 대기(PENDING)로 두고, 운영자가 고객 계좌로 송금한 뒤 confirmManual 로 닫는다(#1016 36번 재설계 S4).
export const refundExecutionEnum = pgEnum('refund_execution', ['AUTO', 'MANUAL']);
// 환불이 «무엇을 되돌린 돈인가». reason_code(출처 표지·고객 사유)와 다른 축이다. null = 모름(ADR-0043, #1016 40번).
export const refundKindEnum = pgEnum('refund_kind', [
  'ITEM_CANCEL',
  'RETURN',
  'PRICE_ADJUSTMENT',
  'SUBSCRIPTION_FEE',
  'PAYMENT_ERROR',
]);
// 고객이 제출한 환불 요청(무통장/가상계좌)의 처리 상태. 관리자가 검토 후 승인 시 실제 환불 실행.
export const refundRequestStatusEnum = pgEnum('refund_request_status', [
  'REQUESTED',
  'APPROVED',
  'REJECTED',
  'CANCELED',
]);

export const cashReceiptTypeEnum = pgEnum('cash_receipt_type', ['소득공제', '지출증빙']);
export const cashReceiptStatusEnum = pgEnum('cash_receipt_status', ['PENDING', 'ISSUED', 'CANCELED', 'FAILED']);
export const cashReceiptProviderEnum = pgEnum('cash_receipt_provider', ['TOSS', 'HYOSUNG_CMS']);

export const paymentStateEntityTypeEnum = pgEnum('payment_state_entity_type', ['INTENT', 'CHARGE', 'REFUND']);

export const paymentStateTriggerTypeEnum = pgEnum('payment_state_trigger_type', [
  'SYSTEM',
  'USER',
  'ADMIN',
  'WEBHOOK',
  'COMMAND',
]);

export const providerWebhookReceiptStatusEnum = pgEnum('provider_webhook_receipt_status', [
  'RECEIVED',
  'PROCESSED',
  'IGNORED_DUPLICATE',
  'FAILED',
]);

export const pointEventTypeEnum = pgEnum('point_event_type', ['EARN', 'REDEEM', 'EARN_CANCEL', 'REDEEM_CANCEL']);

export const pointHoldStatusEnum = pgEnum('point_hold_status', ['AUTHORIZED', 'CAPTURED', 'CANCELLED']);

export const paymentIntentItemTypeEnum = pgEnum('payment_intent_item_type', [
  'PRODUCT',
  'SUBSCRIPTION',
  'SHIPPING_FEE',
  'OTHER',
]);

export const paymentIntentItemDiscountKindEnum = pgEnum('payment_intent_item_discount_kind', [
  'ITEM_PER_UNIT',
  'ITEM_FLAT',
]);

export const paymentIntentOrderDiscountKindEnum = pgEnum('payment_intent_order_discount_kind', ['ORDER']);

export const intentPurposeEnum = pgEnum('intent_purpose', ['PURCHASE', 'SUBSCRIPTION', 'REPAYMENT', 'PAYOUT']);

export const checkoutSessionStatusEnum = pgEnum('checkout_session_status', [
  'PENDING',
  'COMPLETED',
  'EXPIRED',
  'CANCELED',
]);

export const billingMethodStatusEnum = pgEnum('billing_method_status', ['ACTIVE', 'REVOKED', 'DELETED', 'EXPIRED']);

export const billingAgreementStatusEnum = pgEnum('billing_agreement_status', ['ACTIVE', 'SUSPENDED', 'REVOKED']);

export const cmsMemberStatusEnum = pgEnum('cms_member_status', ['PENDING', 'REGISTERED', 'FAILED', 'DELETED']);

// ADR-0027 §3-1. MANDATE_PENDING(결제수단 심사 대기)과 PAST_DUE(진짜 결제 실패)를 분리 —
// 심사 대기 중 실패는 더닝/미수로 세지 않는다.
export const invoiceStatusEnum = pgEnum('invoice_status', [
  'DRAFT',
  'OPEN',
  'MANDATE_PENDING',
  'ATTEMPTING',
  'PAST_DUE',
  'PAID',
  'UNCOLLECTIBLE',
  'MANDATE_REJECTED',
  'VOID',
]);

export const subscriptionBillingMethodRoleEnum = pgEnum('subscription_billing_method_role', ['PRIMARY', 'BACKUP']);

export const subscriptionBillingMethodStatusEnum = pgEnum('subscription_billing_method_status', [
  'ACTIVE',
  'PENDING_MANDATE',
  'REVOKED',
  'FAILED',
]);

export const cmsWithdrawalStatusEnum = pgEnum('cms_withdrawal_status', [
  'REQUESTED',
  'PROCESSING',
  'SUCCEEDED',
  'FAILED',
  'DELETED',
]);

// ─── Tables ──────────────────────────────────────────────────────────────────

export const paymentMethods = pgTable(
  'payment_methods',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: varchar('user_id', { length: 128 }).notNull(),
    type: paymentMethodTypeEnum('type').notNull(),
    displayName: varchar('display_name', { length: 255 }),
    isReusable: boolean('is_reusable').notNull().default(true),
    isDeleted: boolean('is_deleted').notNull().default(false),
    providerData: jsonb('provider_data')
      .$type<Record<string, unknown>>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('idx_payment_methods_user_id').on(table.userId),
    index('idx_payment_methods_user_type').on(table.userId, table.type),
  ],
);

// ─── Payment method catalog & regions ────────────────────────────────────────
// 사용자별 결제수단(payment_methods)과 별개로, 시스템이 지원하는 결제수단 "종류"의
// 카탈로그와 리전(국가)별 가용성을 관리한다. 최종 노출 = 카탈로그 글로벌 on AND 리전 매핑 on.

export const paymentMethodCatalog = pgTable(
  'payment_method_catalog',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    // provider.registry 의 providerType 과 1:1 (예: 'TOSS','NICEPAY','BANK_TRANSFER','POINTS','CMS_BATCH')
    code: varchar('code', { length: 32 }).notNull(),
    displayName: varchar('display_name', { length: 255 }).notNull(),
    description: text('description'),
    // 글로벌 활성화 스위치 (2계층 중 1계층). false 이면 모든 리전에서 숨김.
    isEnabled: boolean('is_enabled').notNull().default(true),
    sortOrder: integer('sort_order').notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [uniqueIndex('uq_payment_method_catalog_code').on(table.code)],
);

export const regions = pgTable(
  'regions',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    // 소문자 ISO 3166-1 alpha-2 (예: 'kr','us'). Medusa region.countries.iso_2 와 정합.
    code: varchar('code', { length: 2 }).notNull(),
    name: varchar('name', { length: 128 }).notNull(),
    isActive: boolean('is_active').notNull().default(true),
    sortOrder: integer('sort_order').notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('uq_regions_code').on(table.code),
    check('regions_code_lowercase', sql`${table.code} = lower(${table.code})`),
  ],
);

export const regionPaymentMethods = pgTable(
  'region_payment_methods',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    regionId: uuid('region_id')
      .notNull()
      .references(() => regions.id, { onDelete: 'cascade' }),
    catalogId: uuid('catalog_id')
      .notNull()
      .references(() => paymentMethodCatalog.id, { onDelete: 'cascade' }),
    // 리전별 활성화 스위치 (2계층 중 2계층).
    isEnabled: boolean('is_enabled').notNull().default(true),
    sortOrder: integer('sort_order').notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('uq_region_payment_methods_region_catalog').on(table.regionId, table.catalogId),
    index('idx_region_payment_methods_region').on(table.regionId),
  ],
);

export const paymentIntents = pgTable(
  'payment_intents',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    payableAmount: integer('payable_amount').notNull(),
    currency: varchar('currency', { length: 3 }).notNull(),
    status: paymentIntentStatusEnum('status').notNull(),
    purpose: intentPurposeEnum('purpose').notNull().default('PURCHASE'),
    userId: varchar('user_id', { length: 128 }),
    paymentMethodId: uuid('payment_method_id').references(() => paymentMethods.id),
    // ADR-0027 §3-2. 인보이스 1 : intent(=출금 시도) 다. 인보이스 기반 정기결제에만 세팅.
    invoiceId: uuid('invoice_id').references((): AnyPgColumn => invoices.id),
    clientSecret: varchar('client_secret', { length: 64 }).notNull(),
    returnUrl: text('return_url'),
    metadata: jsonb('metadata')
      .$type<Record<string, unknown>>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    // Short-lived deadline for an in-flight REQUIRES_ACTION (e.g. Toss checkout) action.
    // Distinct from the 24h intent `expiresAt`; lets an abandoned action be reclaimed in minutes.
    actionExpiresAt: timestamp('action_expires_at', { withTimezone: true }),
    version: integer('version').notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    check('payment_intents_payable_amount_non_negative', sql`${table.payableAmount} >= 0`),
    uniqueIndex('uq_payment_intents_client_secret').on(table.clientSecret),
    index('idx_payment_intents_status_expires_at').on(table.status, table.expiresAt),
    index('idx_payment_intents_status_action_expires_at').on(table.status, table.actionExpiresAt),
    index('idx_payment_intents_user_created_at').on(table.userId, table.createdAt),
    index('idx_payment_intents_invoice_id')
      .on(table.invoiceId)
      .where(sql`${table.invoiceId} IS NOT NULL`),
    // 인보이스당 진행 중 시도는 1개 — 동시 집행(크론/수동/다중 인스턴스)의 이중 출금을 DB 레벨 차단.
    uniqueIndex('uq_payment_intents_live_invoice')
      .on(table.invoiceId)
      .where(sql`${table.invoiceId} IS NOT NULL AND ${table.status} IN ('CREATED', 'PROCESSING', 'PENDING_SETTLEMENT')`),
    uniqueIndex('idx_payment_intents_billing_idempotency_key')
      .on(sql`(${table.metadata}->>'idempotencyKey')`)
      .where(sql`${table.metadata}->>'idempotencyKey' IS NOT NULL`),
  ],
);

export const paymentIntentItems = pgTable(
  'payment_intent_items',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    intentId: uuid('intent_id')
      .notNull()
      .references(() => paymentIntents.id),
    lineId: varchar('line_id', { length: 128 }).notNull(),
    name: varchar('name', { length: 255 }).notNull(),
    itemType: paymentIntentItemTypeEnum('item_type'),
    itemRefId: varchar('item_ref_id', { length: 128 }),
    unitPrice: integer('unit_price').notNull(),
    quantity: integer('quantity').notNull(),
    baseAmount: integer('base_amount').notNull(),
    itemDiscountPerUnitTotal: integer('item_discount_per_unit_total').notNull().default(0),
    itemDiscountFlatTotal: integer('item_discount_flat_total').notNull().default(0),
    payableAmount: integer('payable_amount').notNull(),
    metadata: jsonb('metadata')
      .$type<Record<string, unknown>>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    check('payment_intent_items_unit_price_non_negative', sql`${table.unitPrice} >= 0`),
    check('payment_intent_items_quantity_positive', sql`${table.quantity} > 0`),
    check('payment_intent_items_base_amount_non_negative', sql`${table.baseAmount} >= 0`),
    check('payment_intent_items_discount_per_unit_non_negative', sql`${table.itemDiscountPerUnitTotal} >= 0`),
    check('payment_intent_items_discount_flat_non_negative', sql`${table.itemDiscountFlatTotal} >= 0`),
    check('payment_intent_items_payable_amount_non_negative', sql`${table.payableAmount} >= 0`),
    uniqueIndex('uq_payment_intent_items_intent_line').on(table.intentId, table.lineId),
    index('idx_payment_intent_items_intent_created_at').on(table.intentId, table.createdAt),
  ],
);

export const paymentIntentItemDiscounts = pgTable(
  'payment_intent_item_discounts',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    intentId: uuid('intent_id')
      .notNull()
      .references(() => paymentIntents.id),
    itemId: uuid('item_id')
      .notNull()
      .references(() => paymentIntentItems.id),
    discountRefId: varchar('discount_ref_id', { length: 128 }),
    kind: paymentIntentItemDiscountKindEnum('kind').notNull(),
    amount: integer('amount').notNull(),
    name: varchar('name', { length: 255 }),
    metadata: jsonb('metadata')
      .$type<Record<string, unknown>>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    check('payment_intent_item_discounts_amount_positive', sql`${table.amount} > 0`),
    index('idx_payment_intent_item_discounts_intent').on(table.intentId),
    index('idx_payment_intent_item_discounts_item').on(table.itemId),
  ],
);

export const paymentIntentOrderDiscounts = pgTable(
  'payment_intent_order_discounts',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    intentId: uuid('intent_id')
      .notNull()
      .references(() => paymentIntents.id),
    discountRefId: varchar('discount_ref_id', { length: 128 }),
    kind: paymentIntentOrderDiscountKindEnum('kind').notNull().default('ORDER'),
    amount: integer('amount').notNull(),
    name: varchar('name', { length: 255 }),
    metadata: jsonb('metadata')
      .$type<Record<string, unknown>>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    check('payment_intent_order_discounts_amount_positive', sql`${table.amount} > 0`),
    index('idx_payment_intent_order_discounts_intent').on(table.intentId),
  ],
);

export const charges = pgTable(
  'charges',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    intentId: uuid('intent_id')
      .notNull()
      .references(() => paymentIntents.id),
    paymentMethodId: uuid('payment_method_id')
      .notNull()
      .references(() => paymentMethods.id),
    amount: integer('amount').notNull(),
    currency: varchar('currency', { length: 3 }).notNull(),
    operation: chargeOperationEnum('operation').notNull(),
    status: chargeStatusEnum('status').notNull(),
    providerTransactionId: varchar('provider_transaction_id', { length: 200 }),
    providerIdempotencyKey: varchar('provider_idempotency_key', { length: 255 }).notNull(),
    errorCode: varchar('error_code', { length: 128 }),
    errorMessage: text('error_message'),
    requestPayload: jsonb('request_payload').$type<Record<string, unknown> | null>(),
    responsePayload: jsonb('response_payload').$type<Record<string, unknown> | null>(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    check('charges_amount_positive', sql`${table.amount} > 0`),
    uniqueIndex('uq_charges_provider_idempotency_key').on(table.providerIdempotencyKey),
    uniqueIndex('uq_charges_active_intent_operation')
      .on(table.intentId, table.operation)
      .where(sql`${table.status} in ('CREATED', 'PENDING', 'REQUIRES_ACTION')`),
    index('idx_charges_intent_created_at').on(table.intentId, table.createdAt),
    index('idx_charges_status_created_at').on(table.status, table.createdAt),
  ],
);

export const refunds = pgTable(
  'refunds',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    chargeId: uuid('charge_id')
      .notNull()
      .references(() => charges.id),
    intentId: uuid('intent_id')
      .notNull()
      .references(() => paymentIntents.id),
    amount: integer('amount').notNull(),
    currency: varchar('currency', { length: 3 }).notNull(),
    status: refundStatusEnum('status').notNull(),
    reasonCode: varchar('reason_code', { length: 128 }),
    reasonMessage: text('reason_message'),
    providerRefundId: varchar('provider_refund_id', { length: 200 }),
    execution: refundExecutionEnum('execution').notNull().default('AUTO'),
    kind: refundKindEnum('kind'),
    // FAILED 행에만 채운다: provider 실패 코드(토스 오류 코드 등)와 «같은 환불을 다시 시도하면 될 수 있는가».
    // 영구/일시 분류의 정본은 wallet 이다(스펙 S6). 분류 전에 생긴 FAILED 행은 둘 다 null 이다.
    failureCode: varchar('failure_code', { length: 128 }),
    failureRetryable: boolean('failure_retryable'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    check('refunds_amount_positive', sql`${table.amount} > 0`),
    index('idx_refunds_charge_id').on(table.chargeId),
    index('idx_refunds_intent_id').on(table.intentId),
    index('idx_refunds_status_created_at').on(table.status, table.createdAt),
    // 멤버십 관리자 송금 환불은 계약마다 한 행 — 동시 요청이 두 번 기록하지 못하게 막는다
    uniqueIndex('uq_refunds_membership_manual_transfer')
      .on(table.reasonCode)
      .where(sql`${table.reasonCode} LIKE 'MEMBERSHIP_MANUAL_TRANSFER:%'`),
  ],
);

// 고객이 무통장(가상계좌) 주문에 대해 제출한 환불 요청. 관리자가 검토 후 승인 시 실제 환불 실행.
export const refundRequests = pgTable(
  'refund_requests',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    intentId: uuid('intent_id')
      .notNull()
      .references(() => paymentIntents.id),
    chargeId: uuid('charge_id')
      .notNull()
      .references(() => charges.id),
    userId: varchar('user_id', { length: 128 }),
    amount: integer('amount').notNull(),
    currency: varchar('currency', { length: 3 }).notNull(),
    // 고객이 제출한 환불받을 계좌
    bankCode: varchar('bank_code', { length: 8 }).notNull(), // 토스 2자리 은행코드
    bankName: varchar('bank_name', { length: 64 }),
    accountNumber: varchar('account_number', { length: 32 }).notNull(),
    holderName: varchar('holder_name', { length: 64 }).notNull(),
    status: refundRequestStatusEnum('status').notNull().default('REQUESTED'),
    reason: text('reason'), // 고객 사유
    adminNote: text('admin_note'), // 관리자 처리 메모
    refundId: uuid('refund_id').references(() => refunds.id), // 승인 실행 시 생성된 환불
    processedBy: varchar('processed_by', { length: 128 }),
    processedAt: timestamp('processed_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    check('refund_requests_amount_positive', sql`${table.amount} > 0`),
    index('idx_refund_requests_intent_id').on(table.intentId),
    index('idx_refund_requests_status_created_at').on(table.status, table.createdAt),
    // 한 intent 에 대기중(REQUESTED) 요청은 하나만 — 중복 신청 방지
    uniqueIndex('uq_refund_requests_intent_active')
      .on(table.intentId)
      .where(sql`${table.status} = 'REQUESTED'`),
  ],
);

export const cashReceipts = pgTable(
  'cash_receipts',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    // 현금성(무통장) charge 에 매달린다 — 카드/포인트 charge 는 발급 대상 아님.
    chargeId: uuid('charge_id')
      .notNull()
      .references(() => charges.id),
    intentId: uuid('intent_id')
      .notNull()
      .references(() => paymentIntents.id),
    userId: varchar('user_id', { length: 128 }),
    type: cashReceiptTypeEnum('type').notNull(),
    // 휴대폰번호(소득공제) 또는 사업자등록번호(지출증빙). 토스 customerIdentityNumber.
    customerIdentityNumber: varchar('customer_identity_number', { length: 30 }).notNull(),
    amount: integer('amount').notNull(),
    currency: varchar('currency', { length: 3 }).notNull(),
    status: cashReceiptStatusEnum('status').notNull(),
    // 환불 연동: 누적 취소금액. canceledAmount >= amount 면 status='CANCELED'.
    canceledAmount: integer('canceled_amount').notNull().default(0),
    // 토스 응답값
    receiptKey: varchar('receipt_key', { length: 200 }),
    issueNumber: varchar('issue_number', { length: 9 }),
    receiptUrl: text('receipt_url'),
    errorCode: varchar('error_code', { length: 128 }),
    errorMessage: text('error_message'),
    requestPayload: jsonb('request_payload').$type<Record<string, unknown> | null>(),
    responsePayload: jsonb('response_payload').$type<Record<string, unknown> | null>(),
    issuedAt: timestamp('issued_at', { withTimezone: true }),
    canceledAt: timestamp('canceled_at', { withTimezone: true }),
    provider: cashReceiptProviderEnum('provider').notNull().default('TOSS'),
    providerReceiptId: varchar('provider_receipt_id', { length: 20 }),
    supplyAmount: integer('supply_amount'),
    vatAmount: integer('vat_amount'),
    replacesReceiptId: uuid('replaces_receipt_id'),
    attentionReason: text('attention_reason'),
    attentionAt: timestamp('attention_at', { withTimezone: true }),
    attemptCount: integer('attempt_count').notNull().default(0),
    lastAttemptAt: timestamp('last_attempt_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    check('cash_receipts_amount_positive', sql`${table.amount} > 0`),
    // charge 당 살아있는(PENDING·ISSUED) 현금영수증은 하나만 — 이중발급 방지
    uniqueIndex('uq_cash_receipts_active_charge')
      .on(table.chargeId)
      .where(sql`${table.status} NOT IN ('CANCELED','FAILED')`),
    uniqueIndex('uq_cash_receipts_provider_receipt_id').on(table.providerReceiptId),
    // 앞 영수증 하나를 대신하는 영수증은 하나뿐 — 같은 거절 건을 두 번 새로 발급하지 않게
    uniqueIndex('uq_cash_receipts_replaces_receipt_id').on(table.replacesReceiptId),
    index('idx_cash_receipts_attention').on(table.attentionAt),
    index('idx_cash_receipts_intent').on(table.intentId),
    index('idx_cash_receipts_user_created_at').on(table.userId, table.createdAt),
  ],
);

export const hyosungCashReceiptAudits = pgTable('hyosung_cash_receipt_audits', {
  providerReceiptId: varchar('provider_receipt_id', { length: 20 }).primaryKey(),
  receiptId: uuid('receipt_id'),
  reason: varchar('reason', { length: 32 }).notNull(),
  hyosungStatus: varchar('hyosung_status', { length: 20 }),
  hyosungAmount: integer('hyosung_amount'),
  foundAt: timestamp('found_at', { withTimezone: true }).defaultNow().notNull(),
  resolvedAt: timestamp('resolved_at', { withTimezone: true }),
});

export const paymentStateTransitions = pgTable(
  'payment_state_transitions',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    entityType: paymentStateEntityTypeEnum('entity_type').notNull(),
    entityId: uuid('entity_id').notNull(),
    previousStatus: text('previous_status'),
    newStatus: text('new_status').notNull(),
    reasonCode: varchar('reason_code', { length: 128 }),
    reasonMessage: text('reason_message'),
    triggeredByType: paymentStateTriggerTypeEnum('triggered_by_type').notNull(),
    triggeredById: varchar('triggered_by_id', { length: 128 }),
    correlationId: varchar('correlation_id', { length: 128 }).notNull(),
    causationId: varchar('causation_id', { length: 128 }),
    occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull(),
    payload: jsonb('payload').$type<Record<string, unknown> | null>(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('idx_payment_state_transitions_entity').on(table.entityType, table.entityId, table.occurredAt),
    index('idx_payment_state_transitions_correlation').on(table.correlationId, table.occurredAt),
  ],
);

export const providerWebhookReceipts = pgTable(
  'provider_webhook_receipts',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    providerType: varchar('provider_type', { length: 64 }).notNull(),
    providerEventId: varchar('provider_event_id', { length: 128 }).notNull(),
    payloadHash: varchar('payload_hash', { length: 128 }),
    status: providerWebhookReceiptStatusEnum('status').notNull(),
    receivedAt: timestamp('received_at', { withTimezone: true }).notNull(),
    processedAt: timestamp('processed_at', { withTimezone: true }),
    lastErrorCode: varchar('last_error_code', { length: 128 }),
    lastErrorMessage: text('last_error_message'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('uq_provider_webhook_receipts_provider_event').on(table.providerType, table.providerEventId),
    index('idx_provider_webhook_receipts_status_received_at').on(table.status, table.receivedAt),
  ],
);

export const pointEvents = pgTable(
  'point_events',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: varchar('user_id', { length: 128 }).notNull(),
    eventType: pointEventTypeEnum('event_type').notNull(),
    amount: integer('amount').notNull(),
    originalEventId: uuid('original_event_id'),
    intentId: uuid('intent_id'),
    legId: uuid('leg_id'),
    attemptId: uuid('attempt_id'),
    providerIdempotencyKey: varchar('provider_idempotency_key', { length: 255 }).notNull(),
    providerTransactionId: varchar('provider_transaction_id', { length: 128 }),
    reasonCode: varchar('reason_code', { length: 128 }),
    reasonMessage: text('reason_message'),
    metadata: jsonb('metadata')
      .$type<Record<string, unknown>>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    expiresAt: timestamp('expires_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    check('point_events_amount_non_zero', sql`${table.amount} <> 0`),
    check(
      'point_events_type_amount_consistency',
      sql`(
        (${table.eventType} in ('EARN', 'REDEEM_CANCEL') and ${table.amount} > 0)
        or
        (${table.eventType} in ('REDEEM', 'EARN_CANCEL') and ${table.amount} < 0)
      )`,
    ),
    uniqueIndex('uq_point_events_provider_idempotency_key').on(table.providerIdempotencyKey),
    index('idx_point_events_user_created_at').on(table.userId, table.createdAt),
    index('idx_point_events_intent_leg_created_at').on(table.intentId, table.legId, table.createdAt),
    index('idx_point_events_expires_at').on(table.expiresAt),
  ],
);

export const pointEventDetails = pgTable(
  'point_event_details',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    pointEventId: uuid('point_event_id')
      .notNull()
      .references(() => pointEvents.id),
    userId: varchar('user_id', { length: 128 }).notNull(),
    eventType: pointEventTypeEnum('event_type').notNull(),
    amount: integer('amount').notNull(),
    earnedEventDetailId: uuid('earned_event_detail_id').references((): AnyPgColumn => pointEventDetails.id),
    originalEventDetailId: uuid('original_event_detail_id').references((): AnyPgColumn => pointEventDetails.id),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    check('point_event_details_amount_non_zero', sql`${table.amount} <> 0`),
    check(
      'point_event_details_type_amount_consistency',
      sql`(
        (${table.eventType} in ('EARN', 'REDEEM_CANCEL') and ${table.amount} > 0)
        or
        (${table.eventType} in ('REDEEM', 'EARN_CANCEL') and ${table.amount} < 0)
      )`,
    ),
    index('idx_point_event_details_user_earned_created_at').on(
      table.userId,
      table.earnedEventDetailId,
      table.createdAt,
    ),
    index('idx_point_event_details_point_event_created_at').on(table.pointEventId, table.createdAt),
  ],
);

export const pointHolds = pgTable(
  'point_holds',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: varchar('user_id', { length: 128 }).notNull(),
    intentId: uuid('intent_id').notNull(),
    legId: uuid('leg_id').notNull(),
    authorizeAttemptId: uuid('authorize_attempt_id').notNull(),
    authorizeProviderIdempotencyKey: varchar('authorize_provider_idempotency_key', {
      length: 255,
    }).notNull(),
    amount: integer('amount').notNull(),
    status: pointHoldStatusEnum('status').notNull(),
    capturedEventId: uuid('captured_event_id').references(() => pointEvents.id),
    captureAttemptId: uuid('capture_attempt_id'),
    captureProviderIdempotencyKey: varchar('capture_provider_idempotency_key', {
      length: 255,
    }),
    cancelAttemptId: uuid('cancel_attempt_id'),
    cancelProviderIdempotencyKey: varchar('cancel_provider_idempotency_key', {
      length: 255,
    }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    check('point_holds_amount_positive', sql`${table.amount} > 0`),
    uniqueIndex('uq_point_holds_authorize_provider_idempotency_key').on(table.authorizeProviderIdempotencyKey),
    uniqueIndex('uq_point_holds_capture_provider_idempotency_key')
      .on(table.captureProviderIdempotencyKey)
      .where(sql`${table.captureProviderIdempotencyKey} is not null`),
    uniqueIndex('uq_point_holds_cancel_provider_idempotency_key')
      .on(table.cancelProviderIdempotencyKey)
      .where(sql`${table.cancelProviderIdempotencyKey} is not null`),
    uniqueIndex('uq_point_holds_leg_authorized')
      .on(table.legId)
      .where(sql`${table.status} = 'AUTHORIZED'`),
    index('idx_point_holds_user_status_created_at').on(table.userId, table.status, table.createdAt),
    index('idx_point_holds_leg_created_at').on(table.legId, table.createdAt),
  ],
);

export const pointHoldDetails = pgTable(
  'point_hold_details',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    holdId: uuid('hold_id')
      .notNull()
      .references(() => pointHolds.id),
    earnedEventDetailId: uuid('earned_event_detail_id')
      .notNull()
      .references(() => pointEventDetails.id),
    amount: integer('amount').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    check('point_hold_details_amount_positive', sql`${table.amount} > 0`),
    uniqueIndex('uq_point_hold_details_hold_earned_detail').on(table.holdId, table.earnedEventDetailId),
    index('idx_point_hold_details_earned_event_detail_id').on(table.earnedEventDetailId),
  ],
);

// ─── Billing / Checkout / CMS Tables ─────────────────────────────────────────

export const billingMethods = pgTable(
  'billing_methods',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: varchar('user_id', { length: 128 }).notNull(),
    providerType: varchar('provider_type', { length: 64 }).notNull(),
    billingKey: text('billing_key'),
    customerKey: varchar('customer_key', { length: 128 }),
    cmsMemberId: varchar('cms_member_id', { length: 20 }),
    displayName: varchar('display_name', { length: 255 }),
    method: jsonb('method').$type<Record<string, unknown>>(),
    status: billingMethodStatusEnum('status').notNull().default('ACTIVE'),
    expiresAt: timestamp('expires_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('idx_billing_methods_user_id').on(table.userId),
    index('idx_billing_methods_user_provider_status').on(table.userId, table.providerType, table.status),
  ],
);

export const billingAgreements = pgTable(
  'billing_agreements',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: varchar('user_id', { length: 128 }).notNull(),
    billingMethodId: uuid('billing_method_id')
      .notNull()
      .references(() => billingMethods.id),
    subscriberRef: varchar('subscriber_ref', { length: 255 }).notNull(),
    subscriberType: varchar('subscriber_type', { length: 64 }).notNull(),
    status: billingAgreementStatusEnum('status').notNull().default('ACTIVE'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('uq_billing_agreements_subscriber').on(table.subscriberType, table.subscriberRef),
    index('idx_billing_agreements_user_id').on(table.userId),
    index('idx_billing_agreements_billing_method_id').on(table.billingMethodId),
  ],
);

export const checkoutSessions = pgTable(
  'checkout_sessions',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: varchar('user_id', { length: 128 }).notNull(),
    amount: integer('amount').notNull(),
    currency: varchar('currency', { length: 3 }).notNull(),
    purpose: intentPurposeEnum('purpose').notNull(),
    metadata: jsonb('metadata')
      .$type<Record<string, unknown>>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    successUrl: text('success_url').notNull(),
    cancelUrl: text('cancel_url').notNull(),
    allowComposite: boolean('allow_composite').notNull().default(false),
    intentId: uuid('intent_id').references(() => paymentIntents.id),
    status: checkoutSessionStatusEnum('status').notNull().default('PENDING'),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('idx_checkout_sessions_user_status').on(table.userId, table.status),
    index('idx_checkout_sessions_status_expires_at').on(table.status, table.expiresAt),
  ],
);

export const cmsMembers = pgTable(
  'cms_members',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    billingMethodId: uuid('billing_method_id')
      .notNull()
      .references(() => billingMethods.id),
    userId: varchar('user_id', { length: 128 }).notNull(),
    cmsMemberId: varchar('cms_member_id', { length: 20 }).notNull(),
    paymentCompany: varchar('payment_company', { length: 3 }).notNull(),
    payerName: varchar('payer_name', { length: 15 }).notNull(),
    payerNumber: varchar('payer_number', { length: 10 }).notNull(),
    cashReceiptNumber: varchar('cash_receipt_number', { length: 20 }),
    status: cmsMemberStatusEnum('status').notNull().default('PENDING'),
    resultCode: varchar('result_code', { length: 16 }),
    resultMessage: text('result_message'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('uq_cms_members_cms_member_id').on(table.cmsMemberId),
    index('idx_cms_members_billing_method_id').on(table.billingMethodId),
    index('idx_cms_members_user_id').on(table.userId),
    index('idx_cms_members_status').on(table.status),
  ],
);

export const cmsWithdrawals = pgTable(
  'cms_withdrawals',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    cmsMemberId: varchar('cms_member_id', { length: 20 }).notNull(),
    transactionId: varchar('transaction_id', { length: 30 }).notNull(),
    chargeId: uuid('charge_id')
      .notNull()
      .references(() => charges.id),
    intentId: uuid('intent_id')
      .notNull()
      .references(() => paymentIntents.id),
    paymentDate: varchar('payment_date', { length: 8 }).notNull(),
    amount: integer('amount').notNull(),
    status: cmsWithdrawalStatusEnum('status').notNull().default('REQUESTED'),
    resultCode: varchar('result_code', { length: 16 }),
    resultMessage: text('result_message'),
    actualAmount: integer('actual_amount'),
    fee: integer('fee'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('uq_cms_withdrawals_transaction_id').on(table.transactionId),
    index('idx_cms_withdrawals_intent_id').on(table.intentId),
    index('idx_cms_withdrawals_status_payment_date').on(table.status, table.paymentDate),
  ],
);

export const cmsAgreements = pgTable(
  'cms_agreements',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    cmsMemberId: varchar('cms_member_id', { length: 20 }).notNull(),
    agreementKey: varchar('agreement_key', { length: 64 }),
    fileType: varchar('file_type', { length: 16 }).notNull(),
    fileExtension: varchar('file_extension', { length: 8 }).notNull(),
    status: varchar('status', { length: 32 }).notNull(),
    resultCode: varchar('result_code', { length: 16 }),
    resultMessage: text('result_message'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('idx_cms_agreements_cms_member_id').on(table.cmsMemberId)],
);

// 실시간 계좌조회(FMS-TE-0057) 호출 기록. 건당 유료(100원)이고 계좌번호만으로 예금주 실명이
// 나오므로, 감사 로그 겸 사용자별 시간당 호출 제한의 근거가 된다. 계좌번호는 효성이 마스킹해
// 돌려준 형태(123****890)로만 남기고 실명번호·예금주명은 저장하지 않는다.
export const cmsAccountChecks = pgTable(
  'cms_account_checks',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: varchar('user_id', { length: 128 }).notNull(),
    paymentCompany: varchar('payment_company', { length: 3 }).notNull(),
    maskedPaymentNumber: varchar('masked_payment_number', { length: 32 }),
    verified: boolean('verified').notNull(),
    resultCode: varchar('result_code', { length: 16 }),
    resultMessage: text('result_message'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('idx_cms_account_checks_user_created').on(table.userId, table.createdAt)],
);

// ─── Invoice (미수금) Tables — ADR-0027 ──────────────────────────────────────
// 정기결제 청구 1건의 진실 원천. 청구 스케줄·재시도·더닝·미수 판정을 wallet이 단일 소유하고,
// membership 은 invoice 결과 이벤트(paid/failed/uncollectible)만 구독한다.

export const invoices = pgTable(
  'invoices',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    // 'MEMBERSHIP' 등 문자열 태그 — 특정 서비스 enum 에 결합하지 않는다.
    subscriberType: varchar('subscriber_type', { length: 64 }).notNull(),
    subscriberRef: varchar('subscriber_ref', { length: 255 }).notNull(),
    // 청구 대상 결제수단(생성 시점의 primary). 폴백 시도는 intent 단위로 기록된다.
    billingMethodId: uuid('billing_method_id')
      .notNull()
      .references(() => billingMethods.id),
    amountDue: integer('amount_due').notNull(),
    currency: varchar('currency', { length: 3 }).notNull(),
    // 이 인보이스가 커버하는 구독 주기
    periodStart: date('period_start').notNull(),
    periodEnd: date('period_end').notNull(),
    // 최초 출금 예정일
    dueDate: date('due_date').notNull(),
    status: invoiceStatusEnum('status').notNull().default('OPEN'),
    // 더닝 카운트 — MANDATE_PENDING 중 실패는 세지 않는다(next_attempt_at 만 미룸).
    attemptCount: integer('attempt_count').notNull().default(0),
    // 재시도 정책은 생성 커맨드가 실어준다(ADR-0027 §10-1) — wallet 은 subscriber 별 정책 무지 유지.
    maxAttempts: integer('max_attempts').notNull().default(3),
    retryIntervalHours: integer('retry_interval_hours').notNull().default(48),
    // 다음 charge 시도 시각. 스케줄 대상 상태(OPEN/MANDATE_PENDING/PAST_DUE)는 NOT NULL 강제 —
    // executor 가 (status, next_attempt_at <= now()) 만 보고 스캔해도 놓치는 인보이스가 없다.
    // OPEN 생성 시 due_date 로 초기화. 터미널은 NULL 강제, DRAFT/ATTEMPTING 은 제약 없음(자유).
    nextAttemptAt: timestamp('next_attempt_at', { withTimezone: true }),
    // 터미널(PAID/UNCOLLECTIBLE/MANDATE_REJECTED/VOID) 도달 시각
    finalizedAt: timestamp('finalized_at', { withTimezone: true }),
    // subscriber 가 만든 자연 키(주기당 1) — 예: 'membership:invoice:<contractId>:<periodStart>'
    idempotencyKey: text('idempotency_key').notNull(),
    metadata: jsonb('metadata')
      .$type<Record<string, unknown>>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    // 0원 청구 금지 — charge(amount > 0) 집행이 불가능한 인보이스가 생기면 영구 stuck 이다.
    check('invoices_amount_due_positive', sql`${table.amountDue} > 0`),
    check('invoices_period_valid', sql`${table.periodEnd} >= ${table.periodStart}`),
    check('invoices_attempt_count_non_negative', sql`${table.attemptCount} >= 0`),
    check('invoices_max_attempts_positive', sql`${table.maxAttempts} > 0`),
    check('invoices_retry_interval_hours_positive', sql`${table.retryIntervalHours} > 0`),
    // 터미널 ⇔ finalized_at 세팅 (동치)
    check(
      'invoices_terminal_finalized_consistency',
      sql`(${table.status} IN ('PAID', 'UNCOLLECTIBLE', 'MANDATE_REJECTED', 'VOID')) = (${table.finalizedAt} IS NOT NULL)`,
    ),
    // 스케줄 대상 상태는 next_attempt_at 필수, 터미널은 금지. DRAFT/ATTEMPTING 은 자유(집행 중·미확정).
    check(
      'invoices_next_attempt_status_consistency',
      sql`(
        (${table.status} IN ('OPEN', 'MANDATE_PENDING', 'PAST_DUE') AND ${table.nextAttemptAt} IS NOT NULL)
        OR (${table.status} IN ('PAID', 'UNCOLLECTIBLE', 'MANDATE_REJECTED', 'VOID') AND ${table.nextAttemptAt} IS NULL)
        OR ${table.status} IN ('DRAFT', 'ATTEMPTING')
      )`,
    ),
    uniqueIndex('uq_invoices_idempotency_key').on(table.idempotencyKey),
    index('idx_invoices_subscriber').on(table.subscriberType, table.subscriberRef),
    index('idx_invoices_status_next_attempt_at')
      .on(table.status, table.nextAttemptAt)
      .where(sql`${table.nextAttemptAt} IS NOT NULL`),
  ],
);

// 구독 1 : 결제수단 다 (PRIMARY/BACKUP) — ADR-0027 §3-3.
// 결제수단 변경은 replace 가 아니라 append + soft-revoke 로 이력을 보존한다.
// billing_agreements(구독당 1 유니크)를 단계적으로 대체.
export const subscriptionBillingMethods = pgTable(
  'subscription_billing_methods',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    subscriberType: varchar('subscriber_type', { length: 64 }).notNull(),
    subscriberRef: varchar('subscriber_ref', { length: 255 }).notNull(),
    billingMethodId: uuid('billing_method_id')
      .notNull()
      .references(() => billingMethods.id),
    role: subscriptionBillingMethodRoleEnum('role').notNull().default('PRIMARY'),
    status: subscriptionBillingMethodStatusEnum('status').notNull().default('PENDING_MANDATE'),
    // BACKUP 폴백 순서(작을수록 먼저)
    priority: integer('priority').notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
  },
  (table) => [
    // 활성 PRIMARY 는 구독당 하나만 (PENDING_MANDATE 는 교체 중 병존 허용 — 승격 시 옛 것 revoke)
    uniqueIndex('uq_subscription_billing_methods_active_primary')
      .on(table.subscriberType, table.subscriberRef)
      .where(sql`${table.role} = 'PRIMARY' AND ${table.status} = 'ACTIVE'`),
    // 심사 대기 PRIMARY 도 구독당 하나만 — 여러 개면 승인 후 승격 대상이 비결정적
    uniqueIndex('uq_subscription_billing_methods_pending_primary')
      .on(table.subscriberType, table.subscriberRef)
      .where(sql`${table.role} = 'PRIMARY' AND ${table.status} = 'PENDING_MANDATE'`),
    // 같은 결제수단을 활성/대기 상태로 중복 연결 금지 — 폴백 시 중복 출금 방지
    uniqueIndex('uq_subscription_billing_methods_live_method')
      .on(table.subscriberType, table.subscriberRef, table.billingMethodId)
      .where(sql`${table.status} IN ('ACTIVE', 'PENDING_MANDATE')`),
    // 활성/대기 BACKUP 의 priority 중복 금지 — 폴백 순서 결정성 보장
    uniqueIndex('uq_subscription_billing_methods_live_backup_priority')
      .on(table.subscriberType, table.subscriberRef, table.priority)
      .where(sql`${table.role} = 'BACKUP' AND ${table.status} IN ('ACTIVE', 'PENDING_MANDATE')`),
    index('idx_subscription_billing_methods_subscriber').on(table.subscriberType, table.subscriberRef),
    index('idx_subscription_billing_methods_billing_method_id').on(table.billingMethodId),
  ],
);

// ─── 결제수단별 수수료율 (관리자 입력) ────────────────────────────────────────
// PG 거래별 실 수수료 원천이 없어(승인 응답 미저장) 관리자가 입력한 요율로 근사 계산한다.
// 요율 변경은 UPDATE 가 아니라 새 effective_from 행 추가 — 과거 기간을 다시 조회해도
// 그 시점 요율이 적용되도록 이력을 보존한다.

export const paymentFeeRates = pgTable(
  'payment_fee_rates',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    methodType: paymentMethodTypeEnum('method_type').notNull(),
    // 만분율(basis point): 2.9% = 290
    feeRateBp: integer('fee_rate_bp').notNull(),
    // 이 요율이 적용되기 시작하는 시각(포함). 관리자는 KST 날짜로 입력하고 서버가 자정으로 변환.
    effectiveFrom: timestamp('effective_from', { withTimezone: true }).notNull(),
    memo: varchar('memo', { length: 255 }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    check('payment_fee_rates_bp_range', sql`${table.feeRateBp} >= 0 AND ${table.feeRateBp} <= 10000`),
    uniqueIndex('uq_payment_fee_rates_method_effective').on(table.methodType, table.effectiveFrom),
  ],
);

// ─── Type exports ─────────────────────────────────────────────────────────────

export type PaymentMethodType = (typeof paymentMethodTypeEnum.enumValues)[number];
export type PaymentIntentStatus = (typeof paymentIntentStatusEnum.enumValues)[number];
export type ChargeOperation = (typeof chargeOperationEnum.enumValues)[number];
export type ChargeStatus = (typeof chargeStatusEnum.enumValues)[number];
export type RefundStatus = (typeof refundStatusEnum.enumValues)[number];
export type RefundExecution = (typeof refundExecutionEnum.enumValues)[number];
export type RefundKind = (typeof refundKindEnum.enumValues)[number];
export type CashReceiptType = (typeof cashReceiptTypeEnum.enumValues)[number];
export type CashReceiptStatus = (typeof cashReceiptStatusEnum.enumValues)[number];
export type PaymentStateEntityType = (typeof paymentStateEntityTypeEnum.enumValues)[number];
export type PaymentStateTriggerType = (typeof paymentStateTriggerTypeEnum.enumValues)[number];
export type PointEventType = (typeof pointEventTypeEnum.enumValues)[number];
export type PointHoldStatus = (typeof pointHoldStatusEnum.enumValues)[number];
export type PaymentIntentItemType = (typeof paymentIntentItemTypeEnum.enumValues)[number];
export type PaymentIntentItemDiscountKind = (typeof paymentIntentItemDiscountKindEnum.enumValues)[number];
export type PaymentIntentOrderDiscountKind = (typeof paymentIntentOrderDiscountKindEnum.enumValues)[number];
export type IntentPurpose = (typeof intentPurposeEnum.enumValues)[number];
export type CheckoutSessionStatus = (typeof checkoutSessionStatusEnum.enumValues)[number];
export type BillingMethodStatus = (typeof billingMethodStatusEnum.enumValues)[number];
export type BillingAgreementStatus = (typeof billingAgreementStatusEnum.enumValues)[number];
export type CmsMemberStatus = (typeof cmsMemberStatusEnum.enumValues)[number];
export type CmsWithdrawalStatus = (typeof cmsWithdrawalStatusEnum.enumValues)[number];
export type InvoiceStatus = (typeof invoiceStatusEnum.enumValues)[number];
export type SubscriptionBillingMethodRole = (typeof subscriptionBillingMethodRoleEnum.enumValues)[number];
export type SubscriptionBillingMethodStatus = (typeof subscriptionBillingMethodStatusEnum.enumValues)[number];

// ─── Schema object ────────────────────────────────────────────────────────────

export const walletSchema = {
  paymentMethods,
  paymentMethodCatalog,
  regions,
  regionPaymentMethods,
  paymentIntents,
  paymentIntentItems,
  paymentIntentItemDiscounts,
  paymentIntentOrderDiscounts,
  charges,
  refunds,
  refundRequests,
  cashReceipts,
  paymentStateTransitions,
  providerWebhookReceipts,
  pointEvents,
  pointEventDetails,
  pointHolds,
  pointHoldDetails,
  idempotencyKeys,
  billingMethods,
  billingAgreements,
  checkoutSessions,
  cmsMembers,
  cmsWithdrawals,
  cmsAgreements,
  cmsAccountChecks,
  invoices,
  subscriptionBillingMethods,
  paymentFeeRates,
};

export { idempotencyKeys };

export type WalletSchema = typeof walletSchema;
