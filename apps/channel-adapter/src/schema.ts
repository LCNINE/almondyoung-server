// apps/channel-adapter/src/schema.ts
// 스키마 상단 import에 index 추가
import {
  pgTable,
  uuid,
  varchar,
  jsonb,
  timestamp,
  integer,
  text,
  boolean,
  uniqueIndex,
  index, // ← index 추가
  primaryKey,
  check,
} from 'drizzle-orm/pg-core';

import { sql } from 'drizzle-orm';
import { v7 as uuidv7 } from 'uuid'; // uuid v7 지원 라이브러리 사용
import type { AffectedLine } from '@packages/domain-types';
import type { SalesChannel } from '@packages/event-contracts/streams';
import type { DemoPersistedOrderLine } from './demo/demo-order.provider';

export const eventLogs = pgTable(
  'event_logs',
  {
    id: uuid('id')
      .primaryKey()
      .$defaultFn(() => uuidv7()),

    channelId: uuid('channel_id').notNull(),

    eventType: varchar('event_type', { length: 100 }).notNull(), // order_created, order_cancelled...

    // 외부 시스템 식별자
    externalOrderId: varchar('external_order_id', { length: 255 }).notNull(), // 원 주문 ID
    externalClaimId: varchar('external_claim_id', { length: 255 }), // 취소/환불/교환 ID (nullable)

    // 원본/변환 데이터
    rawData: jsonb('raw_data'),
    transformedData: jsonb('transformed_data'),

    // 처리 상태
    status: varchar('status', { length: 20 }).default('pending'), // pending, processed, failed
    errorMessage: text('error_message'),
    retryCount: integer('retry_count').default(0),

    processedAt: timestamp('processed_at'),
    createdAt: timestamp('created_at').defaultNow(),
  },
  (table) => [
    // 채널+주문+클레임 조합으로 유니크 인덱스(ClaimId 없을 때도 COALESCE)
    sql`CREATE UNIQUE INDEX unique_channel_event
         ON event_logs (channel_id, external_order_id, COALESCE(external_claim_id, ''))`,
    sql`CREATE INDEX idx_event_logs_status ON event_logs (status)`,
  ],
);

// 🔹 동기화 히스토리 테이블
export const syncHistories = pgTable(
  'sync_histories',
  {
    id: varchar('id', { length: 36 })
      .primaryKey()
      .$defaultFn(() => uuidv7()),
    channelId: uuid('channel_id').notNull(),

    syncType: varchar('sync_type', { length: 50 }).notNull(), // products, inventory, orders...
    status: varchar('status', { length: 20 }).notNull(), // success, partial, failed

    totalCount: integer('total_count').default(0),
    successCount: integer('success_count').default(0),
    failedCount: integer('failed_count').default(0),

    startedAt: timestamp('started_at').notNull(),
    completedAt: timestamp('completed_at'),
    errorDetails: jsonb('error_details'),

    createdAt: timestamp('created_at').defaultNow(),
  },
  (table) => [
    sql`CREATE INDEX idx_sync_histories_channel ON sync_histories (channel_id)`,
    sql`CREATE INDEX idx_sync_histories_type ON sync_histories (sync_type)`,
    sql`CREATE INDEX idx_sync_histories_status ON sync_histories (status)`,
  ],
);

export const processedEvents = pgTable(
  'processed_events',
  {
    idempotencyKey: varchar('idempotency_key', { length: 255 }),
    source: varchar('source', { length: 50 }).notNull(),
    eventType: varchar('event_type', { length: 50 }).notNull(),
    resourceId: varchar('resource_id', { length: 100 }).notNull(),
    eventVersion: varchar('event_version', { length: 50 }).notNull(),
    status: varchar('status', { length: 20 }).notNull().default('PROCESSED'),
    errorMessage: text('error_message'),
    retryCount: integer('retry_count').default(0),
    lastRetryAt: timestamp('last_retry_at'),
    createdAt: timestamp('created_at').default(sql`now()`),
    updatedAt: timestamp('updated_at').default(sql`now()`),
  },
  (table) => [
    // 이 4키로 유니크 보장하고 싶다면 유지해도 됨 (비즈니스 키)
    uniqueIndex('uq_processed_source_event').on(table.source, table.eventType, table.resourceId, table.eventVersion),
    // ❌ 기존: uniqueIndex('idx_processed_status')...
    // ✅ 수정: 검색용 일반 인덱스
    index('idx_processed_status').on(table.status),
    index('idx_processed_created').on(table.createdAt),
  ],
);

// 🔹 채널-WMS 주문 매핑 테이블
// WMS는 CTO 구현체라 수정 불가, 어댑터에서 매핑 관리 필요
export const wmsOrderMappings = pgTable(
  'wms_order_mappings',
  {
    id: uuid('id')
      .primaryKey()
      .$defaultFn(() => uuidv7()),

    // 채널 정보
    salesChannel: varchar('sales_channel', { length: 50 }).notNull(), // 'coupang', 'naver', 'medusa'
    channelOrderId: varchar('channel_order_id', { length: 255 }).notNull(), // 채널별 주문 ID

    // WMS 정보
    wmsOrderId: uuid('wms_order_id').notNull(), // WMS에서 반환받은 UUID
    wmsStatus: varchar('wms_status', { length: 50 }), // WMS 주문 상태 (캐시용)

    // 메타데이터
    createdAt: timestamp('created_at').defaultNow(),
    updatedAt: timestamp('updated_at').defaultNow(),
  },
  (table) => [
    // 채널+주문ID 조합으로 유니크 (WMS와 동일한 제약조건)
    uniqueIndex('uq_wms_mapping_channel_order').on(table.salesChannel, table.channelOrderId),
    // WMS UUID로 역방향 조회용
    index('idx_wms_mapping_wms_id').on(table.wmsOrderId),
    index('idx_wms_mapping_created').on(table.createdAt),
  ],
);

// 🔹 채널별 동기화 상태 영속화 테이블
export const syncStatuses = pgTable(
  'sync_statuses',
  {
    id: uuid('id')
      .primaryKey()
      .$defaultFn(() => uuidv7()),
    // ← channelId 타입을 event_logs와 통일 권장 (uuid 쓸지 varchar 쓸지 결정)
    channelId: varchar('channel_id', { length: 50 }).notNull(),
    dataType: varchar('data_type', { length: 50 }).notNull(),
    status: varchar('status', { length: 20 }).notNull(),
    lastSyncAt: timestamp('last_sync_at'),
    lastEventCount: integer('last_event_count').default(0),
    totalSyncs: integer('total_syncs').default(0),
    successfulSyncs: integer('successful_syncs').default(0),
    failedSyncs: integer('failed_syncs').default(0),
    avgProcessingTimeMs: integer('avg_processing_time_ms').default(0),
    lastErrorMessage: text('last_error_message'),
    runStartedAt: timestamp('run_started_at', { withTimezone: true }),
    runStartedByKind: varchar('run_started_by_kind', { length: 10 }),
    runStartedById: varchar('run_started_by_id', { length: 64 }),
    runStartedByName: varchar('run_started_by_name', { length: 100 }),
    /** 수집이 현재 시각까지 다 읽고 끝난 때. 수집이 도는 중이거나 덜 읽었거나 실패했으면 null (#1246). */
    caughtUpAt: timestamp('caught_up_at', { withTimezone: true }),
    updatedAt: timestamp('updated_at').default(sql`now()`),
    createdAt: timestamp('created_at').default(sql`now()`),
  },
  (table) => [
    uniqueIndex('uq_sync_status_channel_data').on(table.channelId, table.dataType),
    // ❌ uniqueIndex → ✅ index
    index('idx_sync_status_status').on(table.status),
    index('idx_sync_status_last_sync').on(table.lastSyncAt),
  ],
);

// 🔹 미매핑 주문 계류 테이블 (채널 상품 → PIM Variant 매핑 대기)
export const pendingOrders = pgTable(
  'pending_orders',
  {
    id: uuid('id')
      .primaryKey()
      .$defaultFn(() => uuidv7()),

    // 채널 정보
    channel: varchar('channel', { length: 50 }).notNull(), // 'coupang', 'naver'
    externalOrderId: varchar('external_order_id', { length: 255 }).notNull(),

    // 상태
    status: varchar('status', { length: 50 }).notNull().default('pending_mapping'),
    // 'pending_mapping' | 'processing' | 'completed' | 'failed'

    // 미매핑 항목 정보 (관리자 UI 표시용)
    unmappedItems: jsonb('unmapped_items')
      .$type<
        {
          channelItemId: string;
          channelItemName: string;
          channelOptionName?: string;
        }[]
      >()
      .notNull(),

    // 원본 주문 데이터 (재처리용)
    rawOrderEvent: jsonb('raw_order_event').notNull(),

    // 처리 정보
    retryCount: integer('retry_count').default(0),
    lastRetryAt: timestamp('last_retry_at'),
    processedAt: timestamp('processed_at'),
    errorMessage: text('error_message'),

    createdAt: timestamp('created_at').defaultNow(),
    updatedAt: timestamp('updated_at').defaultNow(),
  },
  (table) => [
    index('idx_pending_orders_status').on(table.status),
    index('idx_pending_orders_channel').on(table.channel),
    uniqueIndex('uq_pending_orders_external').on(table.channel, table.externalOrderId),
    index('idx_pending_orders_created').on(table.createdAt),
  ],
);

// 🔹 주문 수집 실패 격리 테이블
// Payment Accepted 주문이 Core 판매주문으로 번역될 수 없을 때 durable 하게 보관한다.
// 예: Medusa 주문 라인에 pimVariantId가 없어 채널 상품을 Core catalog variant로 식별하지 못한 경우.
export const orderCollectionFailures = pgTable(
  'order_collection_failures',
  {
    id: uuid('id')
      .primaryKey()
      .$defaultFn(() => uuidv7()),

    channel: varchar('channel', { length: 50 }).notNull(),
    externalOrderId: varchar('external_order_id', { length: 255 }).notNull(),
    reason: varchar('reason', { length: 100 }).notNull(),
    affectedLineIds: jsonb('affected_line_ids').$type<string[]>().notNull(),
    /**
     * 라인별 실패 사유 (#674). nullable 이다 — 옛 행과
     * `collected_order_modification_not_accepted` 행은 사유를 모르는 게 사실이므로
     * 지어내지 않는다. `affected_line_ids` 는 두 사유가 함께 쓰므로 그대로 둔다(rename 아님).
     */
    affectedLines: jsonb('affected_lines').$type<AffectedLine[]>(),
    rawOrder: jsonb('raw_order').$type<Record<string, unknown>>().notNull(),
    sourceUpdatedAt: timestamp('source_updated_at').notNull(),

    status: varchar('status', { length: 30 }).notNull().default('quarantined'),
    // 'quarantined' | 'replayed' | 'closed_lifecycle' | 'closed_already_collected' | 'closed_obsolete'
    // closed_lifecycle: order went terminal (canceled/refunded) before its mapping gap was fixed.
    // closed_already_collected: the order already has a Core sales order, so this quarantine has
    //   nothing left to collect (#647). Usually a false positive from re-polling an order whose
    //   Medusa variant was deleted; it also covers a genuine quarantine that was resolved by a
    //   later poll. Either way there is no action left.
    // closed_obsolete: the path that created this quarantine is gone. Today that is only
    //   `collected_order_modification_not_accepted` — post-collection changes go to Core as
    //   OrderModified since #1016 row 5. Closed in bulk by
    //   scripts/ops/1016-close-obsolete-modification-quarantines.ts.
    replayedAt: timestamp('replayed_at'),
    replayedWmsOrderId: uuid('replayed_wms_order_id'),
    errorMessage: text('error_message'),
    /**
     * 처리 실패(`order_collection_processing_failed`) 행만 쓰는 세 칸 (#1016 1번 행). 다른 사유 행은 0·null 이다.
     * `error_message` 는 종결 사유 칸이라 실패 원인을 섞지 않는다.
     */
    attemptCount: integer('attempt_count').notNull().default(0),
    failedStage: varchar('failed_stage', { length: 30 }),
    lastError: text('last_error'),

    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('uq_order_collection_failure').on(table.channel, table.externalOrderId, table.reason),
    index('idx_order_collection_failures_status').on(table.status),
    index('idx_order_collection_failures_channel').on(table.channel),
    index('idx_order_collection_failures_source_updated').on(table.sourceUpdatedAt),
  ],
);

// 🔹 채널 주문 대사 결과 (#1016 45번). 채널엔 있는데 core 에 없거나(`missing_order`) 채널 취소가 core 에 안 닿은(`cancel_not_applied`) 주문.
// 열린 행은 (channel, external_order_id, kind) 당 하나다(부분 unique). 사람이 닫은 뒤 같은 어긋남이 다시 생기면 새 행이다.
export const orderReconcileFindings = pgTable(
  'order_reconcile_findings',
  {
    id: uuid('id')
      .primaryKey()
      .$defaultFn(() => uuidv7()),
    channel: varchar('channel', { length: 50 }).notNull(),
    externalOrderId: varchar('external_order_id', { length: 255 }).notNull(),
    displayOrderNo: varchar('display_order_no', { length: 64 }),
    kind: varchar('kind', { length: 30 }).notNull(),
    status: varchar('status', { length: 20 }).notNull().default('open'),
    handling: varchar('handling', { length: 10 }).notNull(),
    humanReason: varchar('human_reason', { length: 30 }),
    coreStatus: varchar('core_status', { length: 30 }),
    channelCreatedAt: timestamp('channel_created_at', { withTimezone: true }).notNull(),
    mode: varchar('mode', { length: 10 }).notNull(),
    lastResult: varchar('last_result', { length: 200 }),
    attemptCount: integer('attempt_count').notNull().default(0),
    firstSeenAt: timestamp('first_seen_at', { withTimezone: true }).notNull().defaultNow(),
    lastSeenAt: timestamp('last_seen_at', { withTimezone: true }).notNull().defaultNow(),
    lastAttemptAt: timestamp('last_attempt_at', { withTimezone: true }),
    resolvedAt: timestamp('resolved_at', { withTimezone: true }),
    closedAt: timestamp('closed_at', { withTimezone: true }),
    closedBy: varchar('closed_by', { length: 100 }),
    closeMemo: text('close_memo'),
  },
  (table) => [
    uniqueIndex('uq_order_reconcile_findings_open')
      .on(table.channel, table.externalOrderId, table.kind)
      .where(sql`status = 'open'`),
    index('order_reconcile_findings_status_handling_idx').on(table.status, table.handling),
  ],
);

/**
 * Medusa 예약 투영(#1247). T(cutover_at) 가 비어 있으면 이벤트 소비·대사 모두 아무 것도 쓰지 않는다.
 * 행은 `id = 'singleton'` 하나뿐이다.
 */
export const reservationProjectionSettings = pgTable('reservation_projection_settings', {
  id: text('id').primaryKey(),
  cutoverAt: timestamp('cutover_at', { withTimezone: true }),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  updatedBy: text('updated_by'),
});

/** 주문별로 Medusa 에 마지막으로 반영한 core 줄 상태 버전. */
export const medusaReservationProjectionVersions = pgTable('medusa_reservation_projection_versions', {
  salesOrderId: varchar('sales_order_id').primaryKey(),
  appliedVersion: integer('applied_version').notNull(),
  appliedAt: timestamp('applied_at', { withTimezone: true }).notNull(),
});

/** 예약 대사 회차 기록. */
export const medusaReservationReconcileRuns = pgTable(
  'medusa_reservation_reconcile_runs',
  {
    id: uuid('id')
      .primaryKey()
      .$defaultFn(() => uuidv7()),
    startedAt: timestamp('started_at', { withTimezone: true }).notNull().defaultNow(),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
    status: text('status').notNull(),
    candidates: integer('candidates').notNull().default(0),
    // 한도 판정에 센 «고칠 줄»(dry run 이 set 이라 한 줄) — 멈춘 회차가 화면에 보이는 숫자다. 후보(candidates)와 다르다.
    plannedFixes: integer('planned_fixes').notNull().default(0),
    fixes: integer('fixes').notNull().default(0),
    fixFailures: integer('fix_failures').notNull().default(0),
    deferred: integer('deferred').notNull().default(0),
    unknown: integer('unknown').notNull().default(0),
    oldestUnknownAt: timestamp('oldest_unknown_at', { withTimezone: true }),
    examples: jsonb('examples').notNull().default(sql`'[]'::jsonb`),
    error: text('error'),
    closedAt: timestamp('closed_at', { withTimezone: true }),
    closedBy: text('closed_by'),
    closeReason: text('close_reason'),
    forcedBy: text('forced_by'),
  },
  (table) => [
    check('medusa_reservation_reconcile_runs_status_check', sql`${table.status} in ('applied','halted','skipped','running')`),
    index('medusa_reservation_reconcile_runs_started_idx').on(table.startedAt),
  ],
);

/**
 * 마켓은 이미 팔았는데 core 에 아직 판매주문이 없는 줄 (#1246). 이만큼 빼고 마켓에 재고를 보낸다.
 * core 가 그 주문을 알거나 주문이 취소로 끝나면 지운다.
 */
export const marketUnsettledOrderLines = pgTable(
  'market_unsettled_order_lines',
  {
    channel: varchar('channel', { length: 50 }).$type<SalesChannel>().notNull(),
    externalOrderId: varchar('external_order_id', { length: 255 }).notNull(),
    channelItemId: varchar('channel_item_id', { length: 255 }).notNull(),
    quantity: integer('quantity').notNull(),
    firstSeenAt: timestamp('first_seen_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    // 기본 이름은 63자를 넘어 postgres 가 자른다
    primaryKey({
      name: 'market_unsettled_order_lines_pk',
      columns: [table.channel, table.externalOrderId, table.channelItemId],
    }),
    check('market_unsettled_order_lines_quantity_check', sql`${table.quantity} > 0`),
  ],
);

/** 채널 상품마다 마켓에 보냈거나 보내려는 재고 (#1246). `planned_*` 은 마지막으로 «보내야 한다»고 정한 값이다. */
export const marketStockItems = pgTable(
  'market_stock_items',
  {
    channel: varchar('channel', { length: 50 }).$type<SalesChannel>().notNull(),
    channelItemId: varchar('channel_item_id', { length: 255 }).notNull(),
    /** 네이버 원상품번호. 재고 API 가 요구하며 주문 상세에서 배운다. */
    parentProductId: varchar('parent_product_id', { length: 255 }),
    lastSentQuantity: integer('last_sent_quantity'),
    lastSentAt: timestamp('last_sent_at', { withTimezone: true }),
    /** 마켓 재고가 우리 모르게 바뀌었을 수 있다 — 값이 같아도 다시 보낸다. */
    resendRequestedAt: timestamp('resend_requested_at', { withTimezone: true }),
    plannedQuantity: integer('planned_quantity'),
    plannedCause: varchar('planned_cause', { length: 20 }),
    plannedAt: timestamp('planned_at', { withTimezone: true }),
    failureCount: integer('failure_count').notNull().default(0),
    lastError: text('last_error'),
    nextAttemptAt: timestamp('next_attempt_at', { withTimezone: true }),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [primaryKey({ columns: [table.channel, table.channelItemId] })],
);

// ⚠️ IMPORTANT: This is the INBOX pattern (event reception/processing)
// NOT to be confused with the shared Outbox pattern (libs/events/src/outbox/)
//
// Purpose:
// - Receives events from Kafka and stores them immediately (fast ACK)
// - Separate worker processes them asynchronously (slow external API calls)
// - Prevents Kafka consumer timeout during long-running operations
//
// Shared Outbox is for EVENT PUBLISHING (DB → Kafka)
// This Inbox is for EVENT PROCESSING (Kafka → External APIs)
export const inboxEvents = pgTable(
  'inbox_events',
  {
    id: uuid('id')
      .primaryKey()
      .$defaultFn(() => uuidv7()),

    // 이벤트 식별
    eventType: varchar('event_type', { length: 100 }).notNull(), // 'ProductMasterActiveVersionChanged' 등
    idempotencyKey: varchar('idempotency_key', { length: 255 }),
    // **기본값을 두지 않는다 (ADR-0029 Task 6-C-4).** 기본값이 `'ChannelAdapter'` 이던 시절
    // 이 인자를 생략한 INSERT 는 곧 **아웃박스 적재**였고(옛 디스패처가 그 값으로 행을 골라
    // 발행했다), 그래서 방향이 호출부에 안 보였다 — 6-C-3 이 회수 대상을 5곳으로 잘못 센 것도
    // 그 때문이다. 디스패처가 사라진 지금 그 값으로 들어간 행은 아무도 읽지 않으므로, 생략을
    // NOT NULL 로 실패시킨다. 현재 적재 8곳 전부 명시한다.
    aggregateType: varchar('aggregate_type', { length: 50 }).notNull(),
    aggregateId: varchar('aggregate_id', { length: 255 }).notNull(), // 채널별 주문/상품 ID (varchar)
    partitionKey: varchar('partition_key', { length: 255 }).notNull(), // Kafka 파티션 키

    // 페이로드
    payload: jsonb('payload').notNull(),
    metadata: jsonb('metadata'), // correlationId, causationId 등

    // 상태 관리
    status: varchar('status', { length: 20 }).notNull().default('pending'),
    // 'pending' | 'processing' | 'published' | 'failed'

    // 재시도 관리
    attempts: integer('attempts').notNull().default(0),
    nextAttemptAt: timestamp('next_attempt_at').defaultNow(),
    errorMessage: text('error_message'),

    // 타임스탬프
    eventOccurredAt: timestamp('event_occurred_at'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    publishedAt: timestamp('published_at'),
    failedAt: timestamp('failed_at'),
  },
  (table) => [
    // 상태별 조회 최적화
    index('idx_inbox_status_created').on(table.status, table.createdAt),
    index('idx_inbox_pending_next_attempt').on(table.status, table.nextAttemptAt),
    // 파티션 키 인덱스
    index('idx_inbox_partition_key').on(table.partitionKey),
    index('idx_inbox_aggregate_event_occurred').on(table.aggregateId, table.eventOccurredAt),
    uniqueIndex('uq_inbox_event_idempotency')
      .on(table.eventType, table.idempotencyKey)
      .where(sql`${table.idempotencyKey} is not null`),
  ],
);

/**
 * A durable, per-sales-order record of work derived from shipment events.
 *
 * An inbox event may contain multiple source orders (for a consolidated shipment).
 * Persisting one operation for each order before making provider calls lets a retry
 * resume only the unfinished channel operation instead of broadcasting the event.
 */
export const channelDispatchOperations = pgTable(
  'channel_dispatch_operations',
  {
    id: uuid('id')
      .primaryKey()
      .$defaultFn(() => uuidv7()),
    inboxEventId: uuid('inbox_event_id')
      .notNull()
      .references(() => inboxEvents.id, { onDelete: 'restrict' }),
    dispatchAttemptId: uuid('dispatch_attempt_id'),
    shipmentId: uuid('shipment_id'),
    salesOrderId: uuid('sales_order_id').notNull(),
    operation: varchar('operation', { length: 30 }).notNull(),
    channel: varchar('channel', { length: 50 }).notNull(),
    externalOrderId: varchar('external_order_id', { length: 255 }).notNull(),
    providerIdempotencyKey: varchar('provider_idempotency_key', { length: 255 }).notNull(),
    requestSnapshot: jsonb('request_snapshot').$type<Record<string, unknown>>().notNull(),
    status: varchar('status', { length: 40 }).notNull().default('pending'),
    attempts: integer('attempts').notNull().default(0),
    errorMessage: text('error_message'),
    resultSnapshot: jsonb('result_snapshot').$type<Record<string, unknown>>(),
    lastAttemptAt: timestamp('last_attempt_at'),
    processingStartedAt: timestamp('processing_started_at'),
    leaseExpiresAt: timestamp('lease_expires_at'),
    providerAcknowledgedAt: timestamp('provider_acknowledged_at'),
    succeededAt: timestamp('succeeded_at'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('uq_channel_dispatch_attempt_order_operation').on(
      table.dispatchAttemptId,
      table.salesOrderId,
      table.operation,
    ),
    uniqueIndex('uq_channel_dispatch_inbox_order_operation').on(
      table.inboxEventId,
      table.salesOrderId,
      table.operation,
    ),
    uniqueIndex('uq_channel_dispatch_cancel_order')
      .on(table.salesOrderId, table.operation)
      .where(sql`${table.operation} = 'cancel'`),
    index('idx_channel_dispatch_status_created').on(table.status, table.createdAt),
    index('idx_channel_dispatch_status_lease').on(table.status, table.leaseExpiresAt),
    index('idx_channel_dispatch_attempt').on(table.dispatchAttemptId),
    check('chk_channel_dispatch_operation', sql`${table.operation} in ('dispatch', 'delivery', 'recall', 'cancel')`),
    check(
      'chk_channel_dispatch_status',
      sql`${table.status} in ('pending', 'processing', 'provider_acknowledged', 'succeeded', 'failed', 'manual_adjustment_required')`,
    ),
    check('chk_channel_dispatch_attempts_nonnegative', sql`${table.attempts} >= 0`),
    check(
      'chk_channel_dispatch_identity_shape',
      sql`(
        (${table.operation} = 'cancel' and ${table.dispatchAttemptId} is null and ${table.shipmentId} is null)
        or
        (${table.operation} <> 'cancel' and ${table.dispatchAttemptId} is not null and ${table.shipmentId} is not null)
      )`,
    ),
  ],
);

export const demoRuns = pgTable(
  'demo_runs',
  {
    id: uuid('id').primaryKey(),
    requestId: uuid('request_id').notNull(),
    inputHash: varchar('input_hash', { length: 64 }).notNull(),
    fixtureVersion: varchar('fixture_version', { length: 80 }).notNull().default('demo-logistics-v1'),
    scenario: varchar('scenario', { length: 40 }).notNull(),
    status: varchar('status', { length: 30 }).notNull().default('processing'),
    requestedCount: integer('requested_count').notNull(),
    variantId: uuid('variant_id').notNull(),
    quantity: integer('quantity').notNull(),
    requestInput: jsonb('request_input').$type<Record<string, unknown>>(),
    requestedBy: varchar('requested_by', { length: 255 }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    completedAt: timestamp('completed_at', { withTimezone: true }),
  },
  (table) => [
    uniqueIndex('uq_demo_runs_request_id').on(table.requestId),
    index('idx_demo_runs_created_at').on(table.createdAt),
    check('chk_demo_runs_scenario', sql`${table.scenario} in ('happy_path', 'inventory_shortage')`),
    check('chk_demo_runs_status', sql`${table.status} in ('processing', 'completed', 'partial_failure', 'failed')`),
    check('chk_demo_runs_count', sql`${table.requestedCount} between 1 and 50`),
    check('chk_demo_runs_quantity', sql`${table.quantity} between 1 and 100`),
  ],
);

export const demoRunItems = pgTable(
  'demo_run_items',
  {
    id: uuid('id').primaryKey(),
    runId: uuid('run_id')
      .notNull()
      .references(() => demoRuns.id, { onDelete: 'cascade' }),
    sequence: integer('sequence').notNull(),
    externalOrderId: varchar('external_order_id', { length: 255 }).notNull(),
    orderId: uuid('order_id').notNull(),
    lines: jsonb('lines').$type<DemoPersistedOrderLine[]>(),
    status: varchar('status', { length: 30 }).notNull().default('pending'),
    attempts: integer('attempts').notNull().default(0),
    errorMessage: text('error_message'),
    processingStartedAt: timestamp('processing_started_at', { withTimezone: true }),
    leaseExpiresAt: timestamp('lease_expires_at', { withTimezone: true }),
    enqueuedAt: timestamp('enqueued_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('uq_demo_run_items_run_sequence').on(table.runId, table.sequence),
    uniqueIndex('uq_demo_run_items_external_order').on(table.externalOrderId),
    uniqueIndex('uq_demo_run_items_order_id').on(table.orderId),
    index('idx_demo_run_items_claim').on(table.runId, table.status, table.leaseExpiresAt),
    check('chk_demo_run_items_sequence', sql`${table.sequence} > 0`),
    check('chk_demo_run_items_attempts', sql`${table.attempts} >= 0`),
    check('chk_demo_run_items_status', sql`${table.status} in ('pending', 'processing', 'enqueued', 'failed')`),
  ],
);

// 🔹 PIM-Medusa 상품 매핑 테이블
export const pimMedusaMappings = pgTable(
  'pim_medusa_mappings',
  {
    id: uuid('id')
      .primaryKey()
      .$defaultFn(() => uuidv7()),

    // PIM 정보 (nullable: 실패 케이스도 기록)
    pimMasterId: uuid('pim_master_id').notNull(),
    pimVersionId: uuid('pim_version_id'), // nullable
    pimVersion: integer('pim_version'), // nullable

    // Medusa 정보 (nullable: 실패 시 없을 수 있음)
    medusaProductId: varchar('medusa_product_id', { length: 255 }), // nullable
    medusaHandle: varchar('medusa_handle', { length: 255 }), // nullable

    // 동기화 정보
    syncStatus: varchar('sync_status', { length: 20 }).notNull().default('synced'),
    // 'synced' | 'pending' | 'failed'
    lastSyncedAt: timestamp('last_synced_at').notNull().defaultNow(),
    lastSyncAction: varchar('last_sync_action', { length: 20 }), // 'created' | 'updated' | 'deleted'

    // 에러 추적
    syncErrorCount: integer('sync_error_count').notNull().default(0),
    lastSyncError: text('last_sync_error'),

    // 이 상품의 가격을 넣어 둔 Medusa price list id. 재동기화가 여기서도 상품을 빼야 옛 가격이 남지 않는다.
    // null 은 기록 이전 행이다.
    syncedPriceListIds: text('synced_price_list_ids').array(),

    // 타임스탬프
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    // PIM Master ID로 조회 (가장 빈번한 쿼리)
    uniqueIndex('uq_pim_medusa_master').on(table.pimMasterId),
    // Medusa Product ID로 역조회
    index('idx_pim_medusa_product').on(table.medusaProductId),
    // Medusa Handle로 조회
    index('idx_pim_medusa_handle').on(table.medusaHandle),
    // 동기화 상태별 조회
    index('idx_pim_medusa_sync_status').on(table.syncStatus),
    // 최근 동기화 시간 조회
    index('idx_pim_medusa_last_synced').on(table.lastSyncedAt),
  ],
);

// 🔹 Migration Progress Tracking (Phase 5 - Backfill Script)
// Tracks session-based migration progress with checkpoint support
export const migrationProgress = pgTable(
  'migration_progress',
  {
    id: uuid('id')
      .primaryKey()
      .$defaultFn(() => uuidv7()),

    // Session identification
    sessionId: varchar('session_id', { length: 100 }).notNull().unique(),
    startedAt: timestamp('started_at').notNull().defaultNow(),
    completedAt: timestamp('completed_at'),
    status: varchar('status', { length: 20 }).notNull().default('in_progress'),
    // 'in_progress' | 'completed' | 'failed' | 'paused'

    // Progress counters
    totalMasters: integer('total_masters').notNull().default(0),
    processedCount: integer('processed_count').notNull().default(0),
    successCount: integer('success_count').notNull().default(0),
    failedCount: integer('failed_count').notNull().default(0),
    skippedCount: integer('skipped_count').notNull().default(0),

    // Batch tracking
    batchSize: integer('batch_size').notNull().default(100),
    currentOffset: integer('current_offset').notNull().default(0),
    lastProcessedMasterId: varchar('last_processed_master_id', { length: 100 }),

    // Error tracking
    lastError: text('last_error'),
    errorStackTrace: text('error_stack_trace'),

    updatedAt: timestamp('updated_at').defaultNow(),
  },
  (table) => [
    index('idx_migration_session').on(table.sessionId),
    index('idx_migration_status').on(table.status),
    index('idx_migration_started').on(table.startedAt),
  ],
);

// 🔹 Migration Failure Tracking (Phase 5 - Backfill Script)
// Records individual product failures with snapshot for retry
export const migrationFailures = pgTable(
  'migration_failures',
  {
    id: uuid('id')
      .primaryKey()
      .$defaultFn(() => uuidv7()),

    sessionId: varchar('session_id', { length: 100 }).notNull(),
    masterId: varchar('master_id', { length: 100 }).notNull(),
    versionId: varchar('version_id', { length: 100 }),

    // Error classification
    errorType: varchar('error_type', { length: 50 }).notNull(),
    // 'validation_error' | 'medusa_api_error' | 'network_error' | 'db_error' | 'unknown'
    errorMessage: text('error_message').notNull(),
    stackTrace: text('stack_trace'),

    // Retry tracking
    retryCount: integer('retry_count').notNull().default(0),
    lastRetryAt: timestamp('last_retry_at'),
    resolved: boolean('resolved').notNull().default(false),

    // Snapshot for retry (full PimProductSnapshot)
    snapshot: jsonb('snapshot'),

    createdAt: timestamp('created_at').defaultNow(),
  },
  (table) => [
    index('idx_migration_failures_session').on(table.sessionId),
    index('idx_migration_failures_master').on(table.masterId),
    index('idx_migration_failures_resolved').on(table.resolved),
  ],
);

// 🔹 폴링 기반 외부 데이터 변경 감지용 해시 테이블 (어댑터 공용)
// 외부 시스템을 폴링할 때 같은 리소스가 반복 반환되어도 실제 내용이 바뀌지 않으면
// 다운스트림 이벤트를 발행하지 않도록 dedupe하기 위한 범용 저장소.
// (source, resourceType, resourceId)가 키, hash는 페이로드의 안정적 sha256.
// 신규 폴링 소스/리소스 타입을 추가할 때 별도 테이블 없이 재사용한다.
export const pollingChangeHashes = pgTable(
  'polling_change_hashes',
  {
    source: varchar('source', { length: 50 }).notNull(), // 'medusa', 'naver', 'coupang' …
    resourceType: varchar('resource_type', { length: 50 }).notNull(), // 'order', 'product' …
    resourceId: varchar('resource_id', { length: 255 }).notNull(), // 외부 시스템상의 식별자
    hash: varchar('hash', { length: 64 }).notNull(), // sha256 hex
    lastSeenAt: timestamp('last_seen_at').notNull().defaultNow(),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.source, table.resourceType, table.resourceId] }),
    index('idx_polling_hashes_last_seen').on(table.lastSeenAt),
  ],
);

// 🔹 Cafe24 회원 매핑 테이블 (cafe24MemberId → userId/email)
// user-service HTTP 의존 없이 로컬에서 조회 가능하도록 저장
// Kafka Cafe24Linked 이벤트 수신 시 upsert, Cafe24Unlinked 시 delete
export const cafe24MemberMappings = pgTable('cafe24_member_mappings', {
  cafe24MemberId: varchar('cafe24_member_id', { length: 256 }).primaryKey(),
  userId: varchar('user_id', { length: 256 }).notNull(),
  email: varchar('email', { length: 256 }).notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

// ===============================
// 전체 스키마 객체 Export (Drizzle ORM 규칙)
// ===============================
// 주의: DbService의 타입 체크를 위해 channelAdapterSchema만 사용하세요
// import * as schema를 사용하면 generateUUIDv7 같은 함수도 포함되어 타입 에러 발생
export const channelAdapterSchema = {
  eventLogs,
  syncHistories,
  processedEvents,
  wmsOrderMappings,
  syncStatuses,
  pendingOrders,
  orderCollectionFailures,
  orderReconcileFindings,
  reservationProjectionSettings,
  medusaReservationProjectionVersions,
  medusaReservationReconcileRuns,
  marketUnsettledOrderLines,
  marketStockItems,
  inboxEvents,
  channelDispatchOperations,
  demoRuns,
  demoRunItems,
  pimMedusaMappings,
  migrationProgress,
  migrationFailures,
  cafe24MemberMappings,
  pollingChangeHashes,
} as const;

export type ChannelAdapterSchema = typeof channelAdapterSchema;
