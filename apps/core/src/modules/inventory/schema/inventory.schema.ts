// ../../schema/inventory.schema.ts
import type { ExtraSendReason } from '../../sales-order/lines/core-added-line';
import { sql, eq, type InferSelectModel, type InferInsertModel, InferSelectViewModel } from 'drizzle-orm';
import {
  pgTable,
  pgView,
  uuid,
  char,
  varchar,
  boolean,
  integer,
  numeric,
  bigint,
  bigserial,
  doublePrecision,
  timestamp,
  json,
  jsonb,
  text,
  pgEnum,
  primaryKey,
  unique,
  decimal,
  date,
  index,
  uniqueIndex,
  check,
  foreignKey,
  AnyPgColumn,
} from 'drizzle-orm/pg-core';
import { printOrders, printProductSpecs, printTemplateProducts } from '../../print-order/schema/print-order.schema';
// 타입만 가져온다(런타임 import 없음) — jsonb 칸의 모양은 반품 타입 파일이 정본이다
import type {
  CustomerReturnCsResolution,
  CustomerReturnPrepayment,
  CustomerReturnSettlement,
  CustomerReturnSettlementOutcome,
} from '../../sales-order/customer-return/customer-return.types';
import type { SalesOrderExportFilter } from '../../sales-order/sales-order-export/sales-order-export.types';
import type {
  ManualOrderColumnMapping,
  ManualOrderVendorSite,
} from '../../sales-order/manual-order-input/manual-order-input.types';
// 타입만 가져온다 — 배정 함수 파일은 아무것도 import 하지 않아 순환이 생기지 않는다
import type { AllocationTier } from '../../fulfillment/stock-allocation/allocate';
import type {
  ConsignmentHandoverKind,
  ConsignmentHandoverMethod,
} from '../../fulfillment/carrier-tracking/consignment-handover.judge';
import { ownPhoneSql } from '../../sales-order/related-orders/own-phone.sql';

/*───────────────────────────
 * ENUM DECLARATIONS
 *──────────────────────────*/
export const sourceTypeEnum = pgEnum('source_type', ['direct', 'in_house', 'overseas']);

export const eventStatusEnum = pgEnum('event_status', ['PENDING', 'POSTED', 'VOIDED']);
export const stockStateEnum = pgEnum('stock_state', [
  'ON_HAND', // 출고가능 or 가용재고
  'DEFECTIVE', // 불량
  'IN_TRANSFER', // 창고간 운송중
  'RETURNED', // 반품 — 검수 대기, 판매 불가
]);
/** 상태 전이 타입(enum) */
export const transitionTypeEnum = pgEnum('transition_type', [
  // 기본 흐름
  'RECEIVE', // null → ON_HAND (입고)
  'SHIP', // ON_HAND → null (출고) - 예약 없이 직접 출고
  'MOVE', // 이동 (창고내/창고간 통합)

  // 품질 관리
  'MARK_DEFECT', // ON_HAND → DEFECTIVE (불량 지정) — DEAD(producer 0, 작업4 이후), 제거 예정: dev DB 복구 후(현황판 작업8b)
  'REWORK_GOOD', // DEFECTIVE → ON_HAND (불량 양품화) — DEAD(producer 0, 작업4 이후), 제거 예정: dev DB 복구 후(현황판 작업8b)
  'SCRAP', // (ON_HAND|DEFECTIVE) → null (폐기)

  // 수동 조정 (reason 필드로 상세 사유 기록)
  'ADJUST_UP', // null → ON_HAND (재고 증가)
  'ADJUST_DOWN', // ON_HAND → null (재고 감소)

  // 고객 반품 (K8)
  'RETURN_RECEIVE', // null → RETURNED (반품 입고)
  'RETURN_ACCEPT', // RETURNED → ON_HAND (검수 양품)
  'RETURN_REJECT', // RETURNED → DEFECTIVE (검수 불량·환불 보류)
]);

// 창고 타입 추가
export const warehouseTypeEnum = pgEnum('warehouse_type', ['domestic', 'overseas', 'bonded', 'return']);

export const transferOrderStatusEnum = pgEnum('transfer_order_status', [
  'draft', // 선적 전
  'shipped', // 전량 출발
  'partially_received', // 일부 도착
  'closed', // shipped = received + lost (미도착 잔량 0)
]);

// 살아 있는 값은 confirmed·released 둘이다. pending·active 는 enum 값만 남고 stock_reservations 의 CHECK
// (ck_stock_reservations_status_live)가 막는다 — enum 값 제거는 타입 재생성이 필요해 하지 않는다.
export const reservationStatusEnum = pgEnum('reservation_status', ['pending', 'confirmed', 'released', 'active']);
export const taskStatusEnum = pgEnum('task_status', ['created', 'picking', 'packed', 'shipped', 'canceled']);
export const unavailableReasonEnum = pgEnum('unavailable_reason', ['pb', 'foreign', 'low_margin']);
// V1 'open'(lazy open-box) 은 Task 25 contract 에서 제거됨 — V2 shipment 는 항상 'draft' 로 시작한다.
// 'in_transit'/'delivered' 는 LIVE (Task 19 delivery projection = shipment-delivery-tracking.service).
// 'failed' 는 현재 producer 0 이나 향후 배송 실패 상태로 보존. (delivery-provider의 DeliveryStatus는 별개 타입)
export const shipmentStatusEnum = pgEnum('shipment_status', [
  'shipped',
  'in_transit',
  'delivered',
  'failed',
  'canceled',
  // Outbound V2 states.
  'draft',
  'planned',
  'superseded',
  'recovery_required',
]);
// 뒤의 8개는 입점사 상자 수기 송장용(K3). 계약 `packages/event-contracts/streams/carriers.ts` 와 같아야 한다.
// 14개 모두 이벤트 계약과 같다(`carrier-contract-equality.spec.ts`).
export const carrierEnum = pgEnum('carrier', [
  'CJ',
  'HANJIN',
  'LOTTE',
  'LOGEN',
  'KDEXP',
  'CJGLS',
  'EPOST', // 우체국택배
  'DAESIN', // 대신택배
  'ILYANG', // 일양로지스
  'HDEXP', // 합동택배
  'CVSNET', // GS 편의점택배
  'CUPOST', // CU 편의점택배
  'CHUNIL', // 천일택배
  'KUNYOUNG', // 건영택배
]);
export const matchingStatusEnum = pgEnum('matching_status', ['pending', 'matched', 'ignored']);
export const matchingPriorityEnum = pgEnum('matching_priority', ['normal', 'high']);

// 매칭 전략 enum 추가
export const matchingStrategyEnum = pgEnum('matching_strategy', ['void', 'variant']);

export const settingKeyEnum = pgEnum('setting_key', ['use_sub_barcode', 'use_expiry_separation']);
export const poTypeEnum = pgEnum('po_type', ['domestic', 'foreign']);
export const poStatusEnum = pgEnum('po_status', ['created', 'confirmed', 'received', 'cancelled']);
export const poAuditStatusEnum = pgEnum('po_audit_status', [
  'draft', // 초안 - Not yet submitted
  'pending_audit', // 검토 대기 - Submitted for approval
  'approved', // 승인됨 - Approved
  'rejected', // 거부됨 - Rejected
]);
export const poLineStatusEnum = pgEnum('po_line_status', [
  'requested', // 발주서에 적혔으나 아직 실행 안 됨
  'ordered', // 실제로 발주함 — ordered_qty/unit_price/expected_arrival 이 확정됨
  'unavailable', // 품절·단종 등으로 끝내 발주 못 함 (단방향 종결)
]);
export const inboundStatusEnum = pgEnum('inbound_status', [
  'pending', // 입고 대기 - Initial state
  'applied', // 입고신청 - Applied for inbound  ⚠️ 코드 참조 0건. 되살리지 않는다(#724 항목 7)
  'receiving', // 입고 중 - Currently receiving  ⚠️ 코드 참조 0건. 되살리지 않는다(#724 항목 7)
  'confirmed', // 입고 완료 - Completed
  'short_closed', // 잔량 포기 — 사람이 "이만 기다린다" 고 결정한 종결. 아이템 전용.
]);
export const stockTypeEnum = pgEnum('stock_type', ['physical', 'infinite', 'drop_shipped', 'consignment']);

// Stocktaking status enum
export const stocktakingStatusEnum = pgEnum('stocktaking_status', [
  'draft', // 작성 중 - Being created
  'in_progress', // 진행 중 - Actively counting
  'completed', // 완료 - Counting finished
  'cancelled', // 취소 - Cancelled
]);

// Inbound domain enums
export const inboundMethodEnum = pgEnum('inbound_method', [
  'individual', // 개별입고
  'simple', // 간편입고
  'simple_fullscan', // 전수검사 간편입고
  'planned', // 입고예정검수 기반 실입고
]);
export const inboundReceiptStatusEnum = pgEnum('inbound_receipt_status', ['posted', 'voided']);
/**
 * 회차 라인이 문서 정산에 묶였는가. 커널은 **어느 문서인지는 모르고** 묶였다는 사실만 안다 —
 * 연결은 문서 쪽 링크 테이블이 든다(스펙 §3.2).
 * - `direct` — 입고 화면에서 바로 받은 회차(기본값).
 * - `purchase_order` — 발주 수령이 묶은 회차(발주 문서가 링크를 든다).
 * - `inbound_shipment` — 선적 상자 확정이 만든 회차(`inbound_shipment_box_counts.receipt_line_id` 가 링크다).
 * `direct`·`purchase_order` 는 타입을 만들 때 넣었고 `inbound_shipment` 는 선적 입고 마이그가 `ADD VALUE` 로 더했다.
 * drizzle 마이그레이터는 대기 마이그레이션 전부를 한 트랜잭션으로 돌고 `ADD VALUE` 로 넣은 값은 그 트랜잭션 안에서
 * 쓸 수 없으므로(스펙 §5.1 D9), 값을 더하는 마이그와 같은 배치의 마이그는 새 값을 SQL 로 쓰지 않는다.
 */
export const purchaseOrderDiscrepancyKindEnum = pgEnum('purchase_order_discrepancy_kind', ['short', 'over']);
export const purchaseOrderDiscrepancyReasonEnum = pgEnum('purchase_order_discrepancy_reason', [
  'not_arrived',
  'later',
  'damaged',
  'extra',
  'wrong_item',
]);

export const inboundReceiptSourceEnum = pgEnum('inbound_receipt_source', [
  'direct',
  'purchase_order',
  'inbound_shipment',
]);

// 중국 선적 입고(선적·상자·리스트 줄). 설계: docs/superpowers/specs/2026-11-16-inbound-shipment-boxes-design.md §5.2
export const inboundShipmentStatusEnum = pgEnum('inbound_shipment_status', [
  'draft',
  'expected',
  'receiving',
  'closed',
  'canceled',
]);
export const inboundShipmentBoxDispositionEnum = pgEnum('inbound_shipment_box_disposition', ['stock', 'forward']);
export const inboundShipmentBoxStatusEnum = pgEnum('inbound_shipment_box_status', ['open', 'received']);
export const inboundShipmentBoxOriginEnum = pgEnum('inbound_shipment_box_origin', ['list', 'added']);
export const inboundShipmentCountMethodEnum = pgEnum('inbound_shipment_count_method', ['counted', 'list']);
export const inboundShipmentLineKindEnum = pgEnum('inbound_shipment_line_kind', ['sku', 'free', 'unresolved']);
export const inboundShipmentLineResolutionEnum = pgEnum('inbound_shipment_line_resolution', ['barcode', 'manual']);
export const inboundWorkTypeEnum = pgEnum('inbound_work_type', ['INBOUND', 'PUTAWAY', 'RETURN', 'CANCEL']);
export const putawayShelfInputEnum = pgEnum('putaway_shelf_input', ['scan', 'typed', 'picked']);

export const locationTypeEnum = pgEnum('location_type', ['standard', 'zone']);
// 시스템 로케이션 역할(enum)
export const systemLocationRoleEnum = pgEnum('system_location_role', [
  'inbound_default',
  'return_default',
  'outbound_rework',
  'transit_out',
]);

// 주문 관련 enum 추가
export const orderStatusEnum = pgEnum('order_status', [
  'pending', // 주문 생성 (결제 대기)
  'confirmed', // 주문 확정 (결제 완료)
  // SO 출고/배송 진실은 FO(fulfillmentOrders.status + shippedAt) 도출이 SoT 다(ADR-0017).
  // SO.status 의 실 전이는 pending→confirmed→cancelled 와, 셀메이트 스크립트의 pending→shipped 뿐이다
  // (timeout 은 현재 producer 0 인 예약 값). 물리 제거(pgEnum recast)는 destructive·저가치라 비목표(구 8b 판례).
  'processing', // [DEAD] 미사용 — 도달 불가. 재사용 금지
  // 'shipped'·'delivered' — core 코드 producer 0. 셀메이트 스크립트(scripts/sellmate/mark-shipped-from-csv.ts)가
  // pending 행에 'shipped' 만 쓰고 'delivered' 는 쓰는 곳이 없다. 읽는 곳은 둘 다 «core 밖에서 나갔다(외부 출고)»
  // 뜻으로 읽는다 — 정체 보드 D3. core 출고의 진실은 FO·상자다(ADR-0017)
  'shipped', // 외부 출고(셀메이트) — 위 주석
  'delivered', // 쓰는 곳 없음, 읽기는 외부 출고와 같은 뜻 — 위 주석
  'cancelled', // 취소
  'timeout', // 타임아웃
]);

export const salesChannelEnum = pgEnum('sales_channel', [
  'medusa', // 메두사 (자체 몰)
  'naver', // 네이버 스마트스토어
  'coupang', // 쿠팡
  '3pl', // 3PL
]);

export const eventTypeOrderEnum = pgEnum('event_type_order', [
  'ORDER_CREATED', // 주문 생성
  'ORDER_CONFIRMED', // 주문 확정
  'ORDER_MODIFIED', // 주문 수정
  'ORDER_CANCELLED', // 주문 취소
  'ORDER_REFUND_CREATED', // 환불 생성
]);

export const taskPriorityEnum = pgEnum('task_priority', ['normal', 'high', 'urgent']);
// Task 25 contract: V1 사장값 11개(reserving/unfulfillable/labeled/pending/allocated/picking/picked/
// inspecting/inspected/invoiced/forwarded) 제거. V2 progress calculator(fulfillment-progress.service)가
// 내는 8개 + 'shipped' 가 남는다. 투영은 'shipped' 를 내지 않는다 — 이 값은 apps/core/src 밖의 셀메이트 과도기
// 스크립트(scripts/ops/cellmate-local/mark-core-shipped.sql.js)가 쓰고, 셀메이트 컷오버(#923) 때 걷는다.
export const fulfillmentStatusEnum = pgEnum('fulfillment_status', [
  'created',
  'partially_reserved',
  'ready',
  'processing',
  'shipped',
  'partially_shipped',
  'completed',
  'canceled',
  'recovery_required',
]);
// 옛 FO 단위 직배 'drop_ship' 은 K3 PR 8 이 걷었다 — 직배는 입점사 상자(shipments.supplier_id)다.
export const fulfillmentModeEnum = pgEnum('fulfillment_mode', ['in_house', '3pl']);
export const fulfillmentOrderCreationBacklogStatusEnum = pgEnum('fulfillment_order_creation_backlog_status', [
  'pending',
  'processing',
  'awaiting_matching',
  'completed',
  'not_required',
  'failed',
]);

// FOI 기반 확장 enums
export const pickingMethodEnum = pgEnum('picking_method', ['individual', 'total_picking', 'multi_order']);
export const pickingStrategyEnum = pgEnum('picking_strategy', ['discrete', 'aggregate_then_sort', 'pick_to_tote']);
export const batchStatusEnum = pgEnum('batch_status', ['created', 'picking', 'completed', 'canceled']);
// Outbound V2 expand enums. These are additive and intentionally coexist with V1 enums until Task 25.
export const fulfillmentCommandRequestStatusEnum = pgEnum('fulfillment_command_request_status', [
  'pending',
  'completed',
  'failed',
]);
export const shipmentOperationTypeEnum = pgEnum('shipment_operation_type', [
  'split',
  'consolidate',
  'recipient_revision',
  'cancel',
  'reopen',
  'plan',
  'replan',
  'short_pick',
  'recall',
  'force_dispatch',
  // #1063: 작성 중 박스를 목표 내용에 맞춘 기록(라인 구성 변경·S2 주문 수정). PR 2 부터 쓴다.
  'amend',
  // 운영자가 송장을 무효로 하거나 다시 받은 기록. 자동 무효화(박스 빼기·결품 이탈)는 그 작업이 남긴다.
  'waybill_void',
  'waybill_reissue',
  // 재고를 이 상자에 먼저 배정하거나 그 표시를 거둔 기록. 재고를 내준 상자도 구성원(source)으로 남는다.
  'stock_priority',
  'stock_priority_cancel',
  // 재고 없는 창고 상자를 그 주문만 공급처가 보내게 넘긴 기록과, 공급처 상자를 창고 출고로 되돌린 기록.
  'direct_delivery',
  'direct_delivery_return',
]);
export const shipmentOperationStatusEnum = pgEnum('shipment_operation_status', [
  'pending',
  'completed',
  'failed',
  'recovery_required',
]);
export const shipmentOperationMemberRoleEnum = pgEnum('shipment_operation_member_role', ['source', 'target']);
export const outboundBatchWorkItemStatusEnum = pgEnum('outbound_batch_work_item_status', [
  'queued',
  'picking',
  'ready_to_pack',
  'packing',
  'completed',
  'short_pick_recovery',
  'excluded',
  // 이탈 중 — 목표 0, 집은 물건을 되돌림 바구니로 빼는 동안(스펙 §8). 활성으로 센다(uq_outbound_work_item_active_shipment).
  'withdrawing',
]);
// 이탈이 끝나면 박스가 갈 곳 — draft: 배치 전 풀(planned 그대로), canceled: 전체 취소 완료(스펙 §8).
export const outboundWorkItemExitToEnum = pgEnum('outbound_work_item_exit_to', ['draft', 'canceled']);
export const pickingPlanStatusEnum = pgEnum('picking_plan_status', [
  'draft',
  'active',
  'invalidated',
  'completed',
  'canceled',
]);
export const batchInventorySessionStatusEnum = pgEnum('batch_inventory_session_status', [
  'active',
  'settled',
  'recovery_required',
  'canceled',
]);
export const batchInventoryCustodyTypeEnum = pgEnum('batch_inventory_custody_type', [
  'AT_SOURCE',
  'WORKER',
  'BULK_CART',
  'TOTE',
  'SORTING',
  'PACKING',
  'PACKED',
  'RETURN_PENDING',
  'SETTLED',
]);
export const toteStatusEnum = pgEnum('tote_status', ['available', 'in_use', 'damaged', 'retired']);
export const dispatchAttemptStatusEnum = pgEnum('dispatch_attempt_status', [
  'pending',
  'dispatched',
  'recalled',
  'recovery_required',
]);

// Audit system enums
export const auditEventTypeEnum = pgEnum('audit_event_type', [
  // 사용자 액션
  'USER_LOGIN',
  'USER_LOGOUT',
  'USER_ACTION',

  // 재고 관련
  'STOCK_CREATED',
  'STOCK_UPDATED',
  'STOCK_DELETED',
  'STOCK_RESERVED',
  'STOCK_UNRESERVED',
  'STOCK_MOVED',

  // 주문 관련
  'ORDER_CREATED',
  'ORDER_CONFIRMED',
  'ORDER_CANCELLED',
  'ORDER_MERGED',
  'FULFILLMENT_CREATED',
  'FULFILLMENT_READY',
  'FULFILLMENT_SHIPPED',

  // SKU/상품 관련
  'SKU_CREATED',
  'SKU_UPDATED',
  'SKU_DELETED',
  'PRODUCT_MATCHED',
  'PRODUCT_MATCHING_RESOLVED',

  // 시스템 이벤트
  'SYSTEM_STARTUP',
  'SYSTEM_ERROR',
  'SYSTEM_WARNING',

  // 설정 변경
  'CONFIG_CHANGED',
  'POLICY_CHANGED',
]);

export const auditSeverityEnum = pgEnum('audit_severity', ['INFO', 'WARN', 'ERROR', 'CRITICAL']);

// ── 재고 보충 (#743, 스펙 §4) ──
export const demandSourceEnum = pgEnum('demand_source', ['sellmate', 'core']);
export const demandPatternEnum = pgEnum('demand_pattern', [
  'smooth',
  'intermittent',
  'erratic',
  'lumpy',
  'insufficient',
  'none',
]);
export const demandGradeEnum = pgEnum('demand_grade', ['A', 'B', 'C']);
export const replenishmentOverrideModeEnum = pgEnum('replenishment_override_mode', ['auto', 'excluded']);

export const suppliers = pgTable('suppliers', {
  id: uuid('id').primaryKey().defaultRandom(),
  name: varchar('name', { length: 255 }).notNull(),

  // Contact information
  phone: varchar('phone', { length: 50 }),
  fax: varchar('fax', { length: 50 }),
  email: varchar('email', { length: 255 }),

  // Address information
  zipcode: varchar('zipcode', { length: 20 }),
  address1: varchar('address1', { length: 500 }),
  address2: varchar('address2', { length: 500 }),

  // Business information
  businessRegNo: varchar('business_reg_no', { length: 50 }),
  businessType: varchar('business_type', { length: 100 }),
  ceoName: varchar('ceo_name', { length: 100 }),

  // 사람이 식별하는 짧은 공급사 코드 (예: "LCN"). nullable.
  code: varchar('code', { length: 50 }),

  // Purchase settings
  isDirectDelivery: boolean('is_direct_delivery').notNull().default(false),
  orderCutoffTime: varchar('order_cutoff_time', { length: 10 }),

  // Payment information
  bankName: varchar('bank_name', { length: 100 }),
  bankAccountNo: varchar('bank_account_no', { length: 100 }),
  bankAccountHolder: varchar('bank_account_holder', { length: 100 }),
  // NOTE: Common values: 'prepaid', 'postpaid', 'monthly'. Kept as varchar for flexibility
  paymentMethod: varchar('payment_method', { length: 50 }),

  // Additional metadata
  description: text('description'),
  memo: text('memo'),

  // NOTE: References user-service users table (separate DB), stored as string without FK
  purchaseManagerId: varchar('purchase_manager_id', { length: 36 }),

  defaultWarehouseId: uuid('default_warehouse_id').references(() => warehouses.id, { onDelete: 'restrict' }),

  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const supplierCategories = pgTable('supplier_categories', {
  id: uuid('id').primaryKey().defaultRandom(),
  name: varchar('name', { length: 255 }).notNull().unique(),
  description: text('description'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const supplierCategoryMappings = pgTable(
  'supplier_category_mappings',
  {
    supplierId: uuid('supplier_id')
      .references(() => suppliers.id, { onDelete: 'cascade' })
      .notNull(),
    categoryId: uuid('category_id')
      .references(() => supplierCategories.id, { onDelete: 'cascade' })
      .notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    pk: primaryKey({ columns: [t.supplierId, t.categoryId] }),
  }),
);

/*───────────────────────────
 * MOVEMENT JOBS (헤더/라인/타임라인)
 *──────────────────────────*/
export const movementJobs = pgTable(
  'movement_jobs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    warehouseId: uuid('warehouse_id')
      .references(() => warehouses.id, { onDelete: 'cascade' })
      .notNull(),
    occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull(),
    totalQuantity: integer('total_quantity').notNull().default(0),
    journalId: uuid('journal_id').references(() => stockJournals.id, { onDelete: 'set null' }),
    actorId: uuid('actor_id'),
    memo: varchar('memo', { length: 255 }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    idxMovementJobsWhTime: index('idx_movement_jobs_wh_time').on(t.warehouseId, t.occurredAt),
  }),
);

export const movementJobLines = pgTable(
  'movement_job_lines',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    jobId: uuid('job_id')
      .references(() => movementJobs.id, { onDelete: 'cascade' })
      .notNull(),
    skuId: uuid('sku_id')
      .references(() => skus.id, { onDelete: 'restrict' })
      .notNull(),
    quantity: integer('quantity').notNull(),
    fromLocationId: uuid('from_location_id').references(() => locations.id, { onDelete: 'set null' }),
    toLocationId: uuid('to_location_id').references(() => locations.id, { onDelete: 'set null' }),
    eventId: uuid('event_id').references(() => stockEvents.id, { onDelete: 'set null' }),
    memo: varchar('memo', { length: 255 }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    idxMovementLinesJob: index('idx_movement_lines_job').on(t.jobId),
    idxMovementLinesSku: index('idx_movement_lines_sku').on(t.skuId),
  }),
);

export const movementWorkLogs = pgTable(
  'movement_work_logs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    type: varchar('type', { length: 32 }).notNull().default('MOVE'),
    timestamp: timestamp('timestamp', { withTimezone: true }).notNull().defaultNow(),
    jobId: uuid('job_id').references(() => movementJobs.id, { onDelete: 'set null' }),
    lineId: uuid('line_id').references(() => movementJobLines.id, { onDelete: 'set null' }),
    skuId: uuid('sku_id').references(() => skus.id, { onDelete: 'set null' }),
    warehouseId: uuid('warehouse_id').references(() => warehouses.id, { onDelete: 'set null' }),
    fromLocationId: uuid('from_location_id').references(() => locations.id, { onDelete: 'set null' }),
    toLocationId: uuid('to_location_id').references(() => locations.id, { onDelete: 'set null' }),
    quantity: integer('quantity'),
    eventId: uuid('event_id').references(() => stockEvents.id, { onDelete: 'set null' }),
    reason: varchar('reason', { length: 255 }),
  },
  (t) => ({
    idxMovementWorkTime: index('idx_movement_work_time').on(t.timestamp),
  }),
);

export const transferOrders = pgTable(
  'transfer_orders',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    fromWarehouseId: uuid('from_warehouse_id')
      .references(() => warehouses.id, { onDelete: 'restrict' })
      .notNull(),
    toWarehouseId: uuid('to_warehouse_id')
      .references(() => warehouses.id, { onDelete: 'restrict' })
      .notNull(),
    status: transferOrderStatusEnum('status').notNull().default('draft'),
    // 도착 예정일은 문서 단위다 — 같은 배에 실리므로 라인별로 나눌 이유가 없다.
    eta: timestamp('eta', { mode: 'date' }),
    etaUpdatedAt: timestamp('eta_updated_at', { withTimezone: true }),
    journalId: uuid('journal_id').references(() => stockJournals.id, { onDelete: 'set null' }),
    actorId: uuid('actor_id'),
    memo: varchar('memo', { length: 255 }),
    shippedAt: timestamp('shipped_at', { withTimezone: true }),
    closedAt: timestamp('closed_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    idxTransferOrdersStatus: index('idx_transfer_orders_status').on(t.status, t.createdAt),
    idxTransferOrdersRoute: index('idx_transfer_orders_route').on(t.fromWarehouseId, t.toWarehouseId),
    // 창고 간 이동 전용 문서다. 창고 내 이동은 movement_jobs 가 소유한다.
    ckTransferOrdersCrossWarehouse: check(
      'ck_transfer_orders_cross_warehouse',
      sql`${t.fromWarehouseId} <> ${t.toWarehouseId}`,
    ),
  }),
);

export const transferOrderLines = pgTable(
  'transfer_order_lines',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    transferOrderId: uuid('transfer_order_id')
      .references(() => transferOrders.id, { onDelete: 'cascade' })
      .notNull(),
    skuId: uuid('sku_id')
      .references(() => skus.id, { onDelete: 'restrict' })
      .notNull(),
    fromLocationId: uuid('from_location_id')
      .references(() => locations.id, { onDelete: 'restrict' })
      .notNull(),
    plannedQty: integer('planned_qty').notNull(),
    shippedQty: integer('shipped_qty').notNull().default(0),
    receivedQty: integer('received_qty').notNull().default(0),
    lostQty: integer('lost_qty').notNull().default(0),
    version: integer('version').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    uqTransferOrderLineSku: unique('uq_transfer_order_lines_sku').on(t.transferOrderId, t.skuId, t.fromLocationId),
    idxTransferOrderLinesOrder: index('idx_transfer_order_lines_order').on(t.transferOrderId),
    ckTransferOrderLineQty: check(
      'ck_transfer_order_lines_qty',
      sql`${t.plannedQty} > 0 AND ${t.shippedQty} >= 0 AND ${t.receivedQty} >= 0 AND ${t.lostQty} >= 0`,
    ),
    // 선적량을 넘겨 수령/분실할 수 없다. batch_inventory_sessions 의
    // settled + returned + shortage <= handed_in 과 같은 형태 — 애플리케이션
    // 검증만으로는 샌다는 것을 이미 배웠다.
    ckTransferOrderLineSettlement: check(
      'ck_transfer_order_lines_settlement',
      sql`${t.receivedQty} + ${t.lostQty} <= ${t.shippedQty}`,
    ),
    ckTransferOrderLineShipped: check('ck_transfer_order_lines_shipped', sql`${t.shippedQty} <= ${t.plannedQty}`),
  }),
);

export const transferOrderReceipts = pgTable(
  'transfer_order_receipts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    transferOrderId: uuid('transfer_order_id')
      .references(() => transferOrders.id, { onDelete: 'restrict' })
      .notNull(),
    journalId: uuid('journal_id').references(() => stockJournals.id, { onDelete: 'set null' }),
    receivedAt: timestamp('received_at', { withTimezone: true }).notNull().defaultNow(),
    actorId: uuid('actor_id'),
    memo: varchar('memo', { length: 255 }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    idxTransferOrderReceiptsOrder: index('idx_transfer_order_receipts_order').on(t.transferOrderId, t.receivedAt),
  }),
);

export const transferOrderReceiptLines = pgTable(
  'transfer_order_receipt_lines',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    receiptId: uuid('receipt_id')
      .references(() => transferOrderReceipts.id, { onDelete: 'cascade' })
      .notNull(),
    transferOrderLineId: uuid('transfer_order_line_id')
      .references(() => transferOrderLines.id, { onDelete: 'restrict' })
      .notNull(),
    toLocationId: uuid('to_location_id')
      .references(() => locations.id, { onDelete: 'restrict' })
      .notNull(),
    receivedQty: integer('received_qty').notNull().default(0),
    lostQty: integer('lost_qty').notNull().default(0),
    receiveEventId: uuid('receive_event_id').references(() => stockEvents.id, { onDelete: 'set null' }),
    lostEventId: uuid('lost_event_id').references(() => stockEvents.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    idxTransferOrderReceiptLinesReceipt: index('idx_transfer_order_receipt_lines_receipt').on(t.receiptId),
    ckTransferOrderReceiptLineQty: check(
      'ck_transfer_order_receipt_lines_qty',
      sql`${t.receivedQty} >= 0 AND ${t.lostQty} >= 0 AND (${t.receivedQty} + ${t.lostQty}) > 0`,
    ),
  }),
);

export const holders = pgTable('holders', {
  id: uuid('id').primaryKey().defaultRandom(),
  name: varchar('name', { length: 255 }).notNull(),
  isOurAsset: boolean('is_our_asset').notNull().default(true),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const skus = pgTable(
  'skus',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    holderId: uuid('holder_id')
      .references(() => holders.id, { onDelete: 'cascade' })
      .default('019d0001-0000-7000-a000-000000000001')
      .notNull(),
    groupId: uuid('group_id').references(() => skuGroups.id, { onDelete: 'set null' }),
    optionKey: varchar('option_key', { length: 255 }),

    name: varchar('name', { length: 255 }).notNull(),
    code: varchar('code', { length: 64 }).notNull().unique(),

    stockType: stockTypeEnum('stock_type').notNull().default('physical'),
    deliveryProfileId: uuid('delivery_profile_id').references(() => deliveryProfiles.id, { onDelete: 'set null' }),
    sale1m: integer('sale_1m'),
    sale3m: integer('sale_3m'),
    safetyStock: integer('safety_stock').notNull().default(0), // 안전 재고

    // ===== Extended Metadata Fields (Phase 2 - Step 4) =====

    // 기본 정보 확장
    businessProductName: varchar('business_product_name', { length: 255 }),
    importDeclarationNumber: varchar('import_declaration_number', { length: 100 }),
    logisticsPartnerId: uuid('logistics_partner_id').references(() => suppliers.id, { onDelete: 'set null' }),
    discount: varchar('discount', { length: 100 }),
    manufacturerStar: varchar('manufacturer_star', { length: 100 }),

    // 물리 속성
    productWeight: integer('product_weight'), // in grams
    dimensionWidth: integer('dimension_width'), // in cm
    dimensionHeight: integer('dimension_height'), // in cm
    dimensionDepth: integer('dimension_depth'), // in cm
    // 포장 실측(mm) — 창고 현장에서 잰 값. 위 dimension_* 는 건드리지 않는다.
    packageWidthMm: integer('package_width_mm'),
    packageLengthMm: integer('package_length_mm'),
    packageHeightMm: integer('package_height_mm'),
    // 포장 실측 무게(g). 위 product_weight 는 건드리지 않는다.
    packageWeightG: integer('package_weight_g'),
    productMaterial: text('product_material'),

    // 추가 메타데이터
    koreanName: varchar('korean_name', { length: 255 }),
    maxDiscountQuantity: integer('max_discount_quantity'),
    packagingImporterName: varchar('packaging_importer_name', { length: 255 }),

    // 판매 정보
    productDescription: text('product_description'),
    moq: integer('moq'), // Minimum Order Quantity
    memo2: text('memo2'),
    memo3: text('memo3'),

    // 이미지 관리
    mainImageUrl: varchar('main_image_url', { length: 512 }), // @deprecated - Use skuImages table

    // 유효기간 및 날짜 관리
    expiryDateManagement: boolean('expiry_date_management').notNull().default(false),
    expiryStartDate: timestamp('expiry_start_date', { withTimezone: true }),
    expiryEndDate: timestamp('expiry_end_date', { withTimezone: true }),
    manufacturingDateManagement: boolean('manufacturing_date_management').notNull().default(false),
    isGeneralInventory: boolean('is_general_inventory').notNull().default(true),

    // 유효 기간
    validityStartDate: timestamp('validity_start_date', { withTimezone: true }),
    validityEndDate: timestamp('validity_end_date', { withTimezone: true }),

    // 로케이션 추적
    primaryLocationId: uuid('primary_location_id').references(() => locations.id, { onDelete: 'set null' }),
    secondaryLocationId: uuid('secondary_location_id').references(() => locations.id, { onDelete: 'set null' }),

    // 옵션 그룹
    variantGroupCode: varchar('variant_group_code', { length: 64 }),

    isDeleted: boolean('is_deleted').notNull().default(false),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    // 성능 최적화 인덱스
    idxSkusSafetyStock: index('idx_skus_safety_stock').on(t.safetyStock),
    idxSkusVariantGroup: index('idx_skus_variant_group').on(t.variantGroupCode),
    idxSkusPrimaryLocation: index('idx_skus_primary_location').on(t.primaryLocationId),
    idxSkusWeight: index('idx_skus_weight').on(t.productWeight),
    idxSkusMoq: index('idx_skus_moq').on(t.moq),
    idxSkusGroupId: index('idx_skus_group_id').on(t.groupId), // WMS-internal grouping
  }),
);

export const skuSuppliers = pgTable(
  'sku_suppliers',
  {
    skuId: uuid('sku_id')
      .references(() => skus.id, { onDelete: 'cascade' })
      .notNull(),
    supplierId: uuid('supplier_id')
      .references(() => suppliers.id, { onDelete: 'cascade' })
      .notNull(),
    // 공급사가 자기 시스템에서 이 SKU를 식별하는 코드 (예: "SKU-001"). nullable.
    supplierSku: varchar('supplier_sku', { length: 100 }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    pk: primaryKey(t.skuId, t.supplierId),
  }),
);

export const skuBarcodes = pgTable(
  'sku_barcodes',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    skuId: uuid('sku_id')
      .references(() => skus.id, { onDelete: 'cascade' })
      .notNull(),
    barcode: varchar('barcode', { length: 64 }).notNull().unique(),
    isPrimary: boolean('is_primary').notNull().default(false),
    // 이 바코드 1회 스캔이 뜻하는 낱개 수량. 상자 바코드면 n, 낱개 바코드면 NULL.
    packingUnit: integer('packing_unit'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    ixSkuBarcodesSkuId: index('ix_sku_barcodes_sku_id').on(t.skuId),
    ckPackingUnitPositive: check(
      'ck_sku_barcodes_packing_unit_positive',
      sql`${t.packingUnit} IS NULL OR ${t.packingUnit} >= 1`,
    ),
  }),
);

// ===== SKU 실측 작업 (포장 크기·실물 사진·제조사 바코드) =====
export const skuShelfPositions = pgTable(
  'sku_shelf_positions',
  {
    skuId: uuid('sku_id')
      .primaryKey()
      .references(() => skus.id, { onDelete: 'cascade' }),
    positionCode: varchar('position_code', { length: 64 }).notNull(),
    imageUrl: text('image_url'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    idxCode: index('idx_sku_shelf_positions_code').on(t.positionCode),
  }),
);

export const skuShelfChanges = pgTable(
  'sku_shelf_changes',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    skuId: uuid('sku_id')
      .notNull()
      .references(() => skus.id, { onDelete: 'cascade' }),
    warehouseId: uuid('warehouse_id')
      .notNull()
      .references(() => warehouses.id, { onDelete: 'cascade' }),
    fromLocationId: uuid('from_location_id').references(() => locations.id, { onDelete: 'set null' }),
    toLocationId: uuid('to_location_id').references(() => locations.id, { onDelete: 'set null' }),
    fromCode: varchar('from_code', { length: 64 }),
    toCode: varchar('to_code', { length: 64 }),
    actorId: uuid('actor_id'),
    // now() 는 트랜잭션이 시작한 때라, 잠금을 기다린 뒤 적은 기록이 앞선 기록보다 이른 시각이 될 수 있다.
    occurredAt: timestamp('occurred_at', { withTimezone: true })
      .notNull()
      .default(sql`clock_timestamp()`),
  },
  (t) => ({
    ixSkuWarehouseTime: index('ix_sku_shelf_changes_sku_warehouse_time').on(t.skuId, t.warehouseId, t.occurredAt),
  }),
);

// ===== 셀메이트 저녁 맞추기 (#1304) =====
// #1304 저녁 맞추기 전용 상태 테이블 — 앱 코드는 읽지 않는다. scripts/sellmate 가 raw SQL 로만 쓴다.

/** 셀메이트 품목(옵션 시리얼) ↔ core SKU 짝. */
export const sellmateItemPairs = pgTable('sellmate_item_pairs', {
  optionSerial: varchar('option_serial', { length: 64 }).primaryKey(),
  productSerial: varchar('product_serial', { length: 64 }).notNull(),
  itemName: text('item_name').notNull(),
  barcode: varchar('barcode', { length: 128 }),
  skuId: uuid('sku_id').references(() => skus.id, { onDelete: 'restrict' }),
  matchedBy: varchar('matched_by', { length: 16 }),
  unpairedReason: varchar('unpaired_reason', { length: 32 }),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

/** 저녁 맞추기 실행 기록 (kind: init/apply, status: closed/awaiting_close). */
export const sellmateReconcileRuns = pgTable(
  'sellmate_reconcile_runs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    kind: varchar('kind', { length: 16 }).notNull(),
    status: varchar('status', { length: 24 }).notNull(),
    inputSha256: char('input_sha256', { length: 64 }).notNull().unique(),
    inputSnapshotAt: timestamp('input_snapshot_at', { withTimezone: true }).notNull(),
    cutoverAt: timestamp('cutover_at', { withTimezone: true }),
    uploadFile: text('upload_file'),
    closeInputSha256: char('close_input_sha256', { length: 64 }),
    closeSnapshotAt: timestamp('close_snapshot_at', { withTimezone: true }),
    accepted: jsonb('accepted'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    closedAt: timestamp('closed_at', { withTimezone: true }),
  },
  (t) => ({
    uqInit: uniqueIndex('uq_sellmate_reconcile_runs_init')
      .on(t.kind)
      .where(sql`${t.kind} = 'init'`),
    uqAwaitingClose: uniqueIndex('uq_sellmate_reconcile_runs_awaiting_close')
      .on(t.status)
      .where(sql`${t.status} = 'awaiting_close'`),
  }),
);

/** 실행마다 품목별 계산 결과. */
export const sellmateReconcileItems = pgTable(
  'sellmate_reconcile_items',
  {
    runId: uuid('run_id')
      .notNull()
      .references(() => sellmateReconcileRuns.id, { onDelete: 'cascade' }),
    optionSerial: varchar('option_serial', { length: 64 }).notNull(),
    skuId: uuid('sku_id').notNull(),
    sellmateCurrent: integer('sellmate_current').notNull(),
    sellmateUnshipped: integer('sellmate_unshipped').notNull(),
    s: integer('s').notNull(),
    baselineBefore: integer('baseline_before').notNull(),
    carryBefore: integer('carry_before').notNull(),
    delta: integer('delta').notNull(),
    carryAfter: integer('carry_after').notNull(),
    uploadAvail: integer('upload_avail'),
    uploadedCurrent: integer('uploaded_current'),
    refUnshipped: integer('ref_unshipped'),
    closeVerdict: varchar('close_verdict', { length: 32 }),
    accept: varchar('accept', { length: 16 }),
  },
  (t) => ({
    pk: primaryKey({ columns: [t.runId, t.optionSerial] }),
  }),
);

/** SKU 별 현재 기준선·이월. */
export const sellmateReconcileStates = pgTable(
  'sellmate_reconcile_states',
  {
    skuId: uuid('sku_id')
      .primaryKey()
      .references(() => skus.id, { onDelete: 'restrict' }),
    optionSerial: varchar('option_serial', { length: 64 }).notNull().unique(),
    baseline: integer('baseline').notNull(),
    carry: integer('carry').notNull(),
    frozen: boolean('frozen').notNull().default(false),
    lastRunId: uuid('last_run_id')
      .notNull()
      .references(() => sellmateReconcileRuns.id),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    ckCarryNonNegative: check('ck_sellmate_reconcile_states_carry_nonneg', sql`${t.carry} >= 0`),
  }),
);

/** 셀메이트로 넘겨 받은 주문 (중복 방지). */
export const sellmateHandedOverOrders = pgTable('sellmate_handed_over_orders', {
  salesOrderId: uuid('sales_order_id')
    .primaryKey()
    .references(() => salesOrders.id, { onDelete: 'restrict' }),
  displayId: integer('display_id').notNull(),
  medusaOrderId: varchar('medusa_order_id', { length: 64 }).notNull(),
  runId: uuid('run_id')
    .notNull()
    .references(() => sellmateReconcileRuns.id),
});

export const skuReferencePhotos = pgTable(
  'sku_reference_photos',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    skuId: uuid('sku_id')
      .notNull()
      .references(() => skus.id, { onDelete: 'cascade' }),
    fileId: uuid('file_id').notNull(),
    sortOrder: integer('sort_order').notNull(),
    takenById: uuid('taken_by_id').notNull(),
    takenByLabel: varchar('taken_by_label', { length: 255 }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    idxSkuSort: index('idx_sku_reference_photos_sku_sort').on(t.skuId, t.sortOrder),
  }),
);

export type Sku3dModelStatus = 'draft' | 'approved' | 'needs_revision' | 'needs_more_photos' | 'failed';

export const sku3dModels = pgTable(
  'sku_3d_models',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    skuId: uuid('sku_id')
      .notNull()
      .references(() => skus.id, { onDelete: 'cascade' }),
    version: integer('version').notNull(),
    glbFileId: uuid('glb_file_id'),
    status: varchar('status', { length: 32 }).$type<Sku3dModelStatus>().notNull(),
    notes: jsonb('notes').$type<Record<string, unknown>>().notNull().default({}),
    uploadedById: uuid('uploaded_by_id'),
    uploadedByLabel: varchar('uploaded_by_label', { length: 255 }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    uniqueVersion: uniqueIndex('uq_sku_3d_models_sku_version').on(t.skuId, t.version),
    validVersion: check('ck_sku_3d_models_version', sql`${t.version} > 0`),
    validStatus: check(
      'ck_sku_3d_models_status',
      sql`${t.status} IN ('draft', 'approved', 'needs_revision', 'needs_more_photos', 'failed')`,
    ),
    approvedFile: check('ck_sku_3d_models_approved_file', sql`${t.status} <> 'approved' OR ${t.glbFileId} IS NOT NULL`),
  }),
);

export type Sku3dDimensionBasis = 'body' | 'package' | 'unknown';

export const sku3dWorkshops = pgTable(
  'sku_3d_workshops',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: varchar('tenant_id', { length: 64 }).notNull(),
    skuId: uuid('sku_id')
      .notNull()
      .references(() => skus.id, { onDelete: 'cascade' }),
    ownerId: uuid('owner_id').notNull(),
    ownerLabel: varchar('owner_label', { length: 255 }).notNull(),
    codexSessionId: varchar('codex_session_id', { length: 128 }),
    dimensionBasis: varchar('dimension_basis', { length: 16 })
      .$type<Sku3dDimensionBasis>()
      .notNull()
      .default('unknown'),
    dimensionConfirmedAt: timestamp('dimension_confirmed_at', { withTimezone: true }),
    dimensionConfirmedById: uuid('dimension_confirmed_by_id'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    uqSkuOwner: uniqueIndex('uq_sku_3d_workshops_sku_owner').on(t.skuId, t.ownerId),
    idxOwner: index('idx_sku_3d_workshops_owner').on(t.ownerId, t.updatedAt),
    ckBasis: check('ck_sku_3d_workshops_basis', sql`${t.dimensionBasis} IN ('body','package','unknown')`),
  }),
);

export type Sku3dJobKind = 'create' | 'revise';
export type Sku3dJobUpload = { fileId: string; name: string; sha256: string; bytes: number };
export type Sku3dJobStatus = 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled';

export const sku3dWorkshopJobs = pgTable(
  'sku_3d_workshop_jobs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workshopId: uuid('workshop_id')
      .notNull()
      .references(() => sku3dWorkshops.id, { onDelete: 'cascade' }),
    kind: varchar('kind', { length: 16 }).$type<Sku3dJobKind>().notNull(),
    request: text('request').notNull().default(''),
    baseRevisionId: uuid('base_revision_id'),
    status: varchar('status', { length: 16 }).$type<Sku3dJobStatus>().notNull().default('queued'),
    attempts: integer('attempts').notNull().default(0),
    leaseToken: uuid('lease_token'),
    leaseUntil: timestamp('lease_until', { withTimezone: true }),
    workerId: uuid('worker_id'),
    // 이 작업으로 올라온 비공개 파일 — complete 는 여기 있는 id 만 받는다
    uploads: jsonb('uploads').$type<Sku3dJobUpload[]>().notNull().default([]),
    // 워커가 처음 받은 입력 — 기록(provenance)은 완료 시점이 아니라 이 값으로 남긴다
    inputSnapshot: jsonb('input_snapshot').$type<Record<string, unknown>>(),
    error: text('error'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    startedAt: timestamp('started_at', { withTimezone: true }),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
  },
  (t) => ({
    // 작업실마다 진행 중 작업은 하나 — 버튼 연타·새로고침·같은 세션 동시 수정을 여기서 막는다
    uqActive: uniqueIndex('uq_sku_3d_workshop_jobs_active')
      .on(t.workshopId)
      .where(sql`${t.status} IN ('queued','running')`),
    idxClaim: index('idx_sku_3d_workshop_jobs_claim').on(t.status, t.leaseUntil, t.createdAt),
    ckKind: check('ck_sku_3d_workshop_jobs_kind', sql`${t.kind} IN ('create','revise')`),
    ckStatus: check(
      'ck_sku_3d_workshop_jobs_status',
      sql`${t.status} IN ('queued','running','succeeded','failed','cancelled')`,
    ),
  }),
);

export type Sku3dEventType = 'user_message' | 'assistant_message' | 'progress' | 'status';

export const sku3dWorkshopEvents = pgTable(
  'sku_3d_workshop_events',
  {
    seq: bigserial('seq', { mode: 'number' }).primaryKey(),
    workshopId: uuid('workshop_id')
      .notNull()
      .references(() => sku3dWorkshops.id, { onDelete: 'cascade' }),
    jobId: uuid('job_id'),
    revisionId: uuid('revision_id'),
    type: varchar('type', { length: 32 }).$type<Sku3dEventType>().notNull(),
    authorLabel: varchar('author_label', { length: 255 }),
    body: text('body').notNull().default(''),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    idxWorkshopSeq: index('idx_sku_3d_workshop_events_workshop_seq').on(t.workshopId, t.seq),
    ckType: check(
      'ck_sku_3d_workshop_events_type',
      sql`${t.type} IN ('user_message','assistant_message','progress','status')`,
    ),
  }),
);

export type Sku3dReviewVerdict = 'ready_for_review' | 'needs_revision' | 'needs_photos';

export type Sku3dRevisionReview = {
  summary: string;
  verdict: Sku3dReviewVerdict;
  issues: { where: string; observed: string; expected: string; severity: 'error' | 'minor' }[];
  proposals: string[];
  autoFixes: string[];
  unseenFaces: string[];
  assumptions: string[];
  needsPhotos: string[];
  dimensionsUsed: { widthMm: number; lengthMm: number; heightMm: number; basis: string };
};

export type Sku3dRevisionFiles = {
  renders: string[];
  python: string | null;
  blend: string | null;
  plan: string | null;
};

export const sku3dWorkshopRevisions = pgTable(
  'sku_3d_workshop_revisions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workshopId: uuid('workshop_id')
      .notNull()
      .references(() => sku3dWorkshops.id, { onDelete: 'cascade' }),
    jobId: uuid('job_id')
      .notNull()
      .references(() => sku3dWorkshopJobs.id, { onDelete: 'cascade' }),
    number: integer('number').notNull(),
    glbFileId: uuid('glb_file_id').notNull(),
    glbSha256: char('glb_sha256', { length: 64 }).notNull(),
    glbBytes: integer('glb_bytes').notNull(),
    files: jsonb('files').$type<Sku3dRevisionFiles>().notNull(),
    review: jsonb('review').$type<Sku3dRevisionReview>().notNull(),
    // 원본 사진 id·치수·validator 결과·도구 버전 — 이 버전을 만든 입력 그대로
    provenance: jsonb('provenance').$type<Record<string, unknown>>().notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    // 승인·공개는 이 행에 단계별로 찍는다 — 재시도하면 찍힌 단계는 건너뛴다
    approvedById: uuid('approved_by_id'),
    approvedAt: timestamp('approved_at', { withTimezone: true }),
    publicGlbFileId: uuid('public_glb_file_id'),
    sku3dModelId: uuid('sku_3d_model_id').references(() => sku3dModels.id, { onDelete: 'set null' }),
    publishedAt: timestamp('published_at', { withTimezone: true }),
  },
  (t) => ({
    uqJob: uniqueIndex('uq_sku_3d_workshop_revisions_job').on(t.jobId),
    uqNumber: uniqueIndex('uq_sku_3d_workshop_revisions_number').on(t.workshopId, t.number),
  }),
);

export const sku3dWorkers = pgTable('sku_3d_workers', {
  id: uuid('id').primaryKey().defaultRandom(),
  name: varchar('name', { length: 100 }).notNull(),
  // 키 원문은 발급 때 한 번만 보여 주고 sha256 만 둔다
  keyHash: char('key_hash', { length: 64 }).notNull().unique(),
  maxConcurrency: integer('max_concurrency').notNull().default(1),
  lastSeenAt: timestamp('last_seen_at', { withTimezone: true }),
  revokedAt: timestamp('revoked_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const skuFieldCaptures = pgTable(
  'sku_field_captures',
  {
    skuId: uuid('sku_id')
      .primaryKey()
      .references(() => skus.id, { onDelete: 'cascade' }),
    barcodeStatus: varchar('barcode_status', { length: 20 }).notNull(),
    scannedBarcode: varchar('scanned_barcode', { length: 64 }),
    barcodeConflictSkuId: uuid('barcode_conflict_sku_id').references(() => skus.id, { onDelete: 'set null' }),
    allFacesConfirmed: boolean('all_faces_confirmed').notNull(),
    lastWorkerId: uuid('last_worker_id').notNull(),
    lastWorkerLabel: varchar('last_worker_label', { length: 255 }).notNull(),
    firstCompletedAt: timestamp('first_completed_at', { withTimezone: true }).notNull(),
    lastCompletedAt: timestamp('last_completed_at', { withTimezone: true }).notNull(),
    // 완료 취소는 소프트 삭제 — 값이 있으면 미완료로 본다. 다시 완료하면 비운다
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
    deletedById: uuid('deleted_by_id'),
    deletedByLabel: varchar('deleted_by_label', { length: 255 }),
  },
  (t) => ({
    ckBarcodeStatus: check(
      'ck_sku_field_captures_barcode_status',
      sql`${t.barcodeStatus} IN ('scanned','no_manufacturer','none')`,
    ),
  }),
);

export const skuFieldCaptureEvents = pgTable(
  'sku_field_capture_events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    skuId: uuid('sku_id')
      .notNull()
      .references(() => skus.id, { onDelete: 'cascade' }),
    workerId: uuid('worker_id').notNull(),
    workerLabel: varchar('worker_label', { length: 255 }).notNull(),
    completedAt: timestamp('completed_at', { withTimezone: true }).notNull().defaultNow(),
    // 그 완료가 취소됐으면 찍는다 — 작업 수·내 기록에서 뺀다
    cancelledAt: timestamp('cancelled_at', { withTimezone: true }),
  },
  (t) => ({
    idxWorkerDay: index('idx_sku_field_capture_events_worker_completed').on(t.workerId, t.completedAt),
  }),
);

export const skuImages = pgTable(
  'sku_images',
  {
    id: uuid('id').primaryKey().defaultRandom(),

    skuId: uuid('sku_id')
      .notNull()
      .references(() => skus.id, { onDelete: 'cascade' }),

    uploadId: uuid('upload_id').notNull(),

    isPrimary: boolean('is_primary').notNull().default(true),
    sortOrder: integer('sort_order').notNull().default(0),

    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    idxSkuImagesSkuId: index('idx_sku_images_sku_id').on(t.skuId),
    idxSkuImagesPrimary: index('idx_sku_images_primary').on(t.skuId, t.isPrimary),
    idxSkuImagesSort: index('idx_sku_images_sort').on(t.skuId, t.sortOrder),
  }),
);

export const categories = pgTable('categories', {
  id: uuid('id').primaryKey().defaultRandom(),
  name: varchar('name', { length: 255 }).notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const skuCategories = pgTable('sku_categories', {
  id: uuid('id').primaryKey().defaultRandom(),
  skuId: uuid('sku_id')
    .references(() => skus.id, { onDelete: 'cascade' })
    .notNull(),
  categoryId: uuid('category_id')
    .references(() => categories.id, { onDelete: 'cascade' })
    .notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

// ===== Phase 2 Step 4: New SKU Related Tables =====

// SKU Managers: SKU별 담당자 관리
export const skuManagers = pgTable(
  'sku_managers',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    skuId: uuid('sku_id')
      .references(() => skus.id, { onDelete: 'cascade' })
      .notNull(),

    // 담당자 역할 (모두 nullable - 모든 SKU에 담당자가 필요한 것은 아님)
    designerId: uuid('designer_id'), // 상품디자이너
    purchaseManagerId: uuid('purchase_manager_id'), // 발주담당자
    registrationManagerId: uuid('registration_manager_id'), // 상품등록자

    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    uniqueSkuManager: unique().on(t.skuId),
  }),
);

// SKU Location Movements: SKU 위치 이동 추적
export const skuLocationMovements = pgTable(
  'sku_location_movements',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    skuId: uuid('sku_id')
      .references(() => skus.id, { onDelete: 'cascade' })
      .notNull(),

    barcode: varchar('barcode', { length: 64 }).notNull(),

    // 위치 추적
    fromLocationId: uuid('from_location_id')
      .references(() => locations.id, { onDelete: 'restrict' })
      .notNull(),
    toLocationId: uuid('to_location_id')
      .references(() => locations.id, { onDelete: 'restrict' })
      .notNull(),

    // 이동 상세
    quantity: integer('quantity'), // Nullable for full SKU moves
    reason: text('reason'),
    status: varchar('status', { length: 20 }).notNull().default('completed'),

    // 감사
    movedBy: uuid('moved_by'),
    movementTimestamp: timestamp('movement_timestamp', { withTimezone: true }).notNull().defaultNow(),

    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    idxMovementSku: index('idx_movement_sku').on(t.skuId),
    idxMovementBarcode: index('idx_movement_barcode').on(t.barcode),
    idxMovementTimestamp: index('idx_movement_timestamp').on(t.movementTimestamp),
  }),
);

// ===== SKU GROUPS (WMS-internal warehouse organization) =====
// Groups are metadata labels for organizing similar SKUs (e.g., color/size variants)
// Key design: Groups do NOT cascade delete - SKUs survive when group is deleted (ON DELETE SET NULL)
export const skuGroups = pgTable(
  'sku_groups',
  {
    id: uuid('id').primaryKey().defaultRandom(),

    // Basic info
    name: varchar('name', { length: 255 }).notNull(),
    code: varchar('code', { length: 100 }).notNull().unique(),
    description: text('description'),

    // Metadata
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    idxSkuGroupsCode: index('idx_sku_groups_code').on(t.code),
    idxSkuGroupsName: index('idx_sku_groups_name').on(t.name),
  }),
);

export const deliveryProfiles = pgTable('delivery_profiles', {
  id: uuid('id').primaryKey().defaultRandom(),
  name: varchar('name', { length: 128 }).notNull(),
  sourceType: sourceTypeEnum('source_type').notNull(),
  // 위탁(3PL) 프로필이면 그 업체 화주. 자사 프로필은 비워 둔다.
  holderId: uuid('holder_id').references(() => holders.id, { onDelete: 'restrict' }),
  avgDeliveryDays: integer('avg_delivery_days'),
  // TODO(outbound-v2-contract Task 25): require execution snapshots/modes for profiles used by planned shipments.
  senderSnapshot: jsonb('sender_snapshot'),
  originAddressSnapshot: jsonb('origin_address_snapshot'),
  returnAddressSnapshot: jsonb('return_address_snapshot'),
  carrierAccountRef: varchar('carrier_account_ref', { length: 255 }),
  supportedFulfillmentModes: fulfillmentModeEnum('supported_fulfillment_modes').array(),
  handlingFlags: jsonb('handling_flags'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

// warehouses 테이블에 type 필드 추가
export const warehouses = pgTable('warehouses', {
  id: uuid('id').primaryKey().defaultRandom(),
  name: varchar('name', { length: 128 }).notNull(),
  type: warehouseTypeEnum('type').notNull().default('domestic'), // 창고 타입 추가
  // 판매 대상 창고인가. 성격(type)과 정책(판매성)은 다른 축이다 — 반품 창고를 팔지는
  // 별개 결정이고 지금 우연히 겹칠 뿐이다. 판정은 sellable-warehouses.ts 한 곳에서만 한다.
  //
  // DEFAULT 는 false 다 (fail-closed). true 로 두면 새로 만든 창고가 판매 창고로 태어나,
  // 중국 창고를 만든 순간 아직 배 위에 있는 재고가 storefront 판매가능수량에 합산된다.
  // 반대 방향의 사고(새 창고가 안 팔림)는 눈에 띄고 창고 설정 화면에서 바로 되돌린다.
  isSellable: boolean('is_sellable').notNull().default(false),
  acceptsReturns: boolean('accepts_returns').notNull().default(false),
  location: varchar('location', { length: 256 }),
  // TODO(outbound-v2-contract Task 25): require explicit configuration; null means V2 planning must reject.
  supportedPickingStrategies: pickingStrategyEnum('supported_picking_strategies').array(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

/*───────────────────────────
 * LOCATION
 *──────────────────────────*/
export const locationColumns = pgTable(
  'location_columns',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    warehouseId: uuid('warehouse_id')
      .references(() => warehouses.id, { onDelete: 'cascade' })
      .notNull(),
    columnName: varchar('column_name', { length: 10 }).notNull(),
    displayOrder: integer('display_order'),
    isActive: boolean('is_active').notNull().default(true),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    uqWarehouseColumn: unique().on(t.warehouseId, t.columnName),
    idxColumnsWarehouseName: index('idx_columns_warehouse_name').on(t.warehouseId, t.columnName),
  }),
);

export const locationRacks = pgTable(
  'location_racks',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    columnId: uuid('column_id')
      .references(() => locationColumns.id, { onDelete: 'cascade' })
      .notNull(),
    rackNumber: integer('rack_number').notNull(),
    defaultBinStart: integer('default_bin_start').notNull().default(1),
    defaultBinEnd: integer('default_bin_end').notNull().default(20),
    autoGenerateBins: boolean('auto_generate_bins').notNull().default(true),
    physicalWidth: integer('physical_width'),
    physicalHeight: integer('physical_height'),
    notes: text('notes'),
    isActive: boolean('is_active').notNull().default(true),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    uqColumnRack: unique().on(t.columnId, t.rackNumber),
    idxRacksColumnNumber: index('idx_racks_column_number').on(t.columnId, t.rackNumber),
  }),
);

export const locations = pgTable(
  'locations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    warehouseId: uuid('warehouse_id')
      .references(() => warehouses.id, { onDelete: 'cascade' })
      .notNull(),
    code: varchar('code', { length: 64 }).notNull(),
    locationType: locationTypeEnum('location_type').notNull(),
    rackId: uuid('rack_id').references(() => locationRacks.id, { onDelete: 'cascade' }),
    binIdentifier: varchar('bin_identifier', { length: 20 }),
    displayName: varchar('display_name', { length: 128 }),
    capacityLimit: integer('capacity_limit'),
    fifoRank: integer('fifo_rank'),
    isExpirySeparated: boolean('is_expiry_separated').notNull().default(false),
    isActive: boolean('is_active').notNull().default(true),
    notes: text('notes'),
    // 시스템 로케이션 보호 필드
    isSystem: boolean('is_system').notNull().default(false),
    systemRole: systemLocationRoleEnum('system_role'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    uqWarehouseCode: unique().on(t.warehouseId, t.code),
    uqWarehouseSystemRole: unique().on(t.warehouseId, t.systemRole),
    ckLocationsType: check(
      'ck_locations_type',
      sql`(
        (location_type = 'standard' AND rack_id IS NOT NULL AND bin_identifier IS NOT NULL)
        OR 
        (location_type = 'zone' AND rack_id IS NULL AND bin_identifier IS NULL)
    )`,
    ),
    ckLocationsSystemRole: check(
      'ck_locations_system_role',
      sql`( (is_system = true AND system_role IS NOT NULL) OR (is_system = false AND system_role IS NULL) )`,
    ),
    ckLocationsSystemZone: check('ck_locations_system_zone', sql`( is_system = false OR location_type = 'zone' )`),
    locationsWarehouseType: index('idx_locations_warehouse_type').on(t.warehouseId, t.locationType),
    locationsRackBin: index('idx_locations_rack_bin').on(t.rackId, t.binIdentifier),
  }),
);

// indexes moved into table definitions above

/*───────────────────────────
 * REQUEST IDEMPOTENCY (P2-4)
 * 입고/이동 요청 전체의 멱등 기록. 이벤트 레벨 stock_events.idempotency_key 와 별개의
 * 요청(핸들러) 레벨 방어 — 스펙 docs/superpowers/specs/2026-07-09-inbound-movement-idempotency-design.md §4.1
 *──────────────────────────*/
export const inventoryIdempotencyRequests = pgTable(
  'inventory_idempotency_requests',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    endpoint: varchar('endpoint', { length: 64 }).notNull(),
    key: varchar('key', { length: 128 }).notNull(),
    // SHA-256(JSON.stringify(dto)) hex — 키 오용(같은 키, 다른 본문) 감지
    requestHash: varchar('request_hash', { length: 64 }).notNull(),
    // null = 처리 중(커밋 전에는 외부 미관찰). 완료 시 핸들러 반환값 저장
    response: jsonb('response'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    uqEndpointKey: uniqueIndex('uq_inv_idem_requests_endpoint_key').on(t.endpoint, t.key),
    idxCreatedAt: index('idx_inv_idem_requests_created_at').on(t.createdAt),
    // 물류앱 기기가 올린 결과 모름을 요청 키만으로 판정한다(어느 endpoint 인지 모른다)
    idxKey: index('idx_inv_idem_requests_key').on(t.key),
  }),
);

/*───────────────────────────
 * STOCK LEDGER
 *──────────────────────────*/
export const stockJournals = pgTable('stock_journals', {
  id: uuid('id').primaryKey().defaultRandom(),
  sourceType: varchar('source_type', { length: 64 }),
  sourceId: uuid('source_id'),
  idempotencyKey: varchar('idempotency_key', { length: 128 }).unique(),
  actorId: uuid('actor_id'),
});

export const stockEvents = pgTable(
  'stock_events',
  {
    id: uuid('id').primaryKey().defaultRandom(),

    journalId: uuid('journal_id').references(() => stockJournals.id),

    skuId: uuid('sku_id')
      .notNull()
      .references(() => skus.id),

    fromWarehouseId: uuid('from_warehouse_id').references(() => warehouses.id),
    fromLocationId: uuid('from_location_id').references(() => locations.id, { onDelete: 'set null' }),
    toWarehouseId: uuid('to_warehouse_id').references(() => warehouses.id),
    toLocationId: uuid('to_location_id').references(() => locations.id, { onDelete: 'set null' }),

    fromState: stockStateEnum('from_state'),
    toState: stockStateEnum('to_state'),
    transitionType: transitionTypeEnum('transition_type').notNull(),

    quantity: integer('quantity').notNull(), // 항상 양수

    occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull(),
    recordedAt: timestamp('recorded_at', { withTimezone: true }).notNull().defaultNow(),

    idempotencyKey: varchar('idempotency_key', { length: 128 }).unique(),
    eventStatus: eventStatusEnum('event_status').notNull().default('POSTED'),
    reversalOfEventId: uuid('reversal_of_event_id'),
    voidedByEventId: uuid('voided_by_event_id'),
    correctsEventId: uuid('corrects_event_id'),
    reason: varchar('reason', { length: 255 }),
  },
  (t) => ({
    ixGrainTime: index('ix_stock_events_grain_time').on(t.skuId, t.fromWarehouseId, t.toWarehouseId, t.occurredAt),
    ixFromLocationTime: index('ix_stock_events_from_location_time').on(t.fromLocationId, t.occurredAt),
    ixToLocationTime: index('ix_stock_events_to_location_time').on(t.toLocationId, t.occurredAt),
    ixFromWarehouseTime: index('ix_stock_events_from_warehouse_time').on(t.fromWarehouseId, t.occurredAt),
    ixToWarehouseTime: index('ix_stock_events_to_warehouse_time').on(t.toWarehouseId, t.occurredAt),
    uqReversalOfEvent: uniqueIndex('uq_stock_events_reversal_of_event')
      .on(t.reversalOfEventId)
      .where(sql`${t.reversalOfEventId} IS NOT NULL`),
    ixCorrects: index('ix_stock_events_corrects')
      .on(t.correctsEventId)
      .where(sql`${t.correctsEventId} IS NOT NULL`),
    ixOccurred: index('ix_stock_events_occurred').on(t.occurredAt),
    ixRecorded: index('ix_stock_events_recorded').on(t.recordedAt),
    ckQtyPositive: check('ck_events_qty_positive', sql`${t.quantity} > 0`),
    ckStatesDifferent: check(
      'ck_events_states_diff',
      sql`(${t.fromState} is distinct from ${t.toState}) 
          OR (${t.fromLocationId} is distinct from ${t.toLocationId})
          OR (${t.fromWarehouseId} is distinct from ${t.toWarehouseId})`,
    ),
    ckSidePresent: check('ck_events_side_present', sql`(${t.fromState} is not null) or (${t.toState} is not null)`),
    ckFromLocNeedsWh: check(
      'ck_events_fromloc_has_wh',
      sql`(${t.fromLocationId} is null) or (${t.fromWarehouseId} is not null)`,
    ),
    ckToLocNeedsWh: check(
      'ck_events_toloc_has_wh',
      sql`(${t.toLocationId} is null) or (${t.toWarehouseId} is not null)`,
    ),
  }),
);

export const stockEventDetails = pgTable('stock_event_details', {
  eventId: uuid('event_id')
    .primaryKey()
    .references(() => stockEvents.id, { onDelete: 'cascade' }),
  unitCost: bigint('unit_cost', { mode: 'number' }),
  supplierId: uuid('supplier_id').references(() => suppliers.id, { onDelete: 'set null' }),
  memo: varchar('memo', { length: 255 }),
  inProgress: boolean('in_progress').notNull().default(false),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const stockEventNotes = pgTable(
  'stock_event_notes',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    eventId: uuid('event_id')
      .notNull()
      .references(() => stockEvents.id, { onDelete: 'cascade' }),
    memo: varchar('memo', { length: 255 }).notNull(),
    actorId: uuid('actor_id'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    ixEvent: index('ix_stock_event_notes_event').on(t.eventId),
  }),
);

export const stockEventEdits = pgTable(
  'stock_event_edits',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    eventId: uuid('event_id')
      .notNull()
      .references(() => stockEvents.id, { onDelete: 'cascade' }),
    kind: varchar('kind', { length: 8 }).$type<'edit' | 'delete'>().notNull(),
    work: varchar('work', { length: 32 }).notNull(),
    actorId: uuid('actor_id'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),

    warehouseIdBefore: uuid('warehouse_id_before').references(() => warehouses.id),
    warehouseIdAfter: uuid('warehouse_id_after').references(() => warehouses.id),
    supplierIdBefore: uuid('supplier_id_before').references(() => suppliers.id, { onDelete: 'set null' }),
    supplierIdAfter: uuid('supplier_id_after').references(() => suppliers.id, { onDelete: 'set null' }),
    quantityBefore: integer('quantity_before').notNull(),
    quantityAfter: integer('quantity_after').notNull(),
    unitCostBefore: bigint('unit_cost_before', { mode: 'number' }),
    unitCostAfter: bigint('unit_cost_after', { mode: 'number' }),
    stockQtyBefore: integer('stock_qty_before'),
    stockQtyAfter: integer('stock_qty_after'),
  },
  (t) => ({
    ixKindTime: index('ix_stock_event_edits_kind_time').on(t.kind, t.createdAt),
    ixEvent: index('ix_stock_event_edits_event').on(t.eventId, t.createdAt),
    ckKind: check('ck_stock_event_edits_kind', sql`${t.kind} in ('edit','delete')`),
  }),
);

export const stockLedgers = pgTable(
  'stock_ledgers',
  {
    skuId: uuid('sku_id')
      .notNull()
      .references(() => skus.id, { onDelete: 'restrict' }),
    warehouseId: uuid('warehouse_id')
      .notNull()
      .references(() => warehouses.id),
    locationId: uuid('location_id')
      .notNull()
      .references(() => locations.id),
    stockState: stockStateEnum('stock_state').notNull(),
    qty: integer('qty').notNull().default(0),
    version: integer('version').notNull().default(1),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    pk: primaryKey({ columns: [t.skuId, t.warehouseId, t.locationId, t.stockState] }),
    ckNonNegative: check('ck_ledgers_non_negative', sql`${t.qty} >= 0`),
    ckVersionPositive: check('ck_stock_ledgers_version_positive', sql`${t.version} > 0`),
    ixLookup: index('ix_ledgers_lookup').on(t.skuId, t.warehouseId, t.locationId, t.stockState),
  }),
);

// 재고 현황 테이블
// stockSummary를 VIEW로 전환 - 실시간 집계를 위한 PostgreSQL VIEW
export const stockSummary = pgView('stock_summary_view', {
  skuId: uuid('sku_id').notNull(),
  warehouseId: uuid('warehouse_id').notNull(),
  skuName: varchar('sku_name', { length: 255 }),
  warehouseName: varchar('warehouse_name', { length: 255 }),

  // 물리적 재고
  onHandQty: integer('on_hand_qty').notNull().default(0),
  defectiveQty: integer('defective_qty').notNull().default(0),
  inTransferQty: integer('in_transfer_qty').notNull().default(0),
  returnedQty: integer('returned_qty').notNull().default(0),

  // 예약 상태
  reservedQty: integer('reserved_qty').notNull().default(0),
  availableQty: integer('available_qty').notNull().default(0),

  // 예정 상태
  inboundPendingQty: integer('inbound_pending_qty').notNull().default(0),
  onOrderQty: integer('on_order_qty').notNull().default(0),
  transferPendingQty: integer('transfer_pending_qty').notNull().default(0),

  // 계산된 전망
  projectedAvailableQty: integer('projected_available_qty').notNull().default(0),

  lastCalculatedAt: timestamp('last_calculated_at', { withTimezone: true }).notNull(),
}).as(sql`
    SELECT
        s.id as sku_id,
        w.id as warehouse_id,
        s.name as sku_name,
        w.name as warehouse_name,

        -- 물리적 재고
        COALESCE(on_hand.qty, 0) as on_hand_qty,
        COALESCE(defective.qty, 0) as defective_qty,
        COALESCE(in_transfer.qty, 0) as in_transfer_qty,
        COALESCE(returned.qty, 0) as returned_qty,

        -- 예약 상태
        COALESCE(reserved.qty, 0) as reserved_qty,
        -- 가용재고 = ON_HAND 합 − confirmed 예약 합 (ADR-0001).
        -- transit_out 을 다시 빼지 말 것: 출발 창고에서만 빠지고 도착 창고에 더해지지 않아
        -- 사내 이동만으로 전사 판매가능수량이 줄고, 옛 inbound_plan_items 기반이었을 때 실제 이동
        -- (stock_journals)이 끝나도 줄지 않는다. 등가성은 view-parity.integration.spec.ts 가 고정한다.
        COALESCE(on_hand.qty, 0) - COALESCE(reserved.qty, 0) as available_qty,

        -- 예정 상태
        COALESCE(inbound_pending.qty, 0) as inbound_pending_qty,
        0 as on_order_qty,
        COALESCE(transit_out.qty, 0) as transfer_pending_qty,

        -- 계산된 전망
        COALESCE(on_hand.qty, 0) - COALESCE(reserved.qty, 0) + COALESCE(inbound_pending.qty, 0) as projected_available_qty,

        NOW() as last_calculated_at

    FROM skus s
    CROSS JOIN warehouses w
    LEFT JOIN (
        SELECT sku_id, warehouse_id, SUM(qty) as qty
        FROM stock_ledgers
        WHERE stock_state = 'ON_HAND'
        GROUP BY sku_id, warehouse_id
    ) on_hand ON s.id = on_hand.sku_id AND w.id = on_hand.warehouse_id
    LEFT JOIN (
        SELECT sku_id, warehouse_id, SUM(qty) as qty
        FROM stock_ledgers
        WHERE stock_state = 'DEFECTIVE'
        GROUP BY sku_id, warehouse_id
    ) defective ON s.id = defective.sku_id AND w.id = defective.warehouse_id
    LEFT JOIN (
        SELECT sku_id, warehouse_id, SUM(qty) as qty
        FROM stock_ledgers
        WHERE stock_state = 'IN_TRANSFER'
        GROUP BY sku_id, warehouse_id
    ) in_transfer ON s.id = in_transfer.sku_id AND w.id = in_transfer.warehouse_id
    LEFT JOIN (
        -- ::text 비교: drizzle migrate 는 대기 마이그레이션 전부를 한 트랜잭션으로 돌려, 같은 실행에서
        -- ADD VALUE 한 enum 값을 = 'RETURNED' 로 쓰면 PG 가 "unsafe use of new value" 로 거절한다.
        SELECT sku_id, warehouse_id, SUM(qty) as qty
        FROM stock_ledgers
        WHERE stock_state::text = 'RETURNED'
        GROUP BY sku_id, warehouse_id
    ) returned ON s.id = returned.sku_id AND w.id = returned.warehouse_id
    LEFT JOIN (
        SELECT sku_id, warehouse_id, SUM(quantity) as qty
        FROM stock_reservations
        WHERE status = 'confirmed'
        GROUP BY sku_id, warehouse_id
    ) reserved ON s.id = reserved.sku_id AND w.id = reserved.warehouse_id
    LEFT JOIN (
        -- 입고예정 = 남은 수량이 있는 실발주 라인(스펙 §5.1). 출발 창고(source_warehouse_id) 기준이다.
        -- 술어는 procurement/services/purchase-order-outstanding.sql.ts 와 같은 식이어야 한다 —
        -- 파리티는 expected-arrivals-parity.integration.spec.ts 가 고정한다. COALESCE: CHECK 처럼 NULL 을 통과시키지 않기 위해.
        SELECT pol.sku_id, po.source_warehouse_id AS warehouse_id,
               SUM(COALESCE(pol.ordered_qty, 0) - pol.received_qty) as qty
        FROM purchase_order_lines pol
        INNER JOIN purchase_orders po ON po.id = pol.po_id
        WHERE pol.status = 'ordered'
          AND pol.closed_at IS NULL
          AND pol.received_qty < COALESCE(pol.ordered_qty, 0)
          AND po.status::text <> 'cancelled'
        GROUP BY pol.sku_id, po.source_warehouse_id
    ) inbound_pending ON s.id = inbound_pending.sku_id AND w.id = inbound_pending.warehouse_id
    LEFT JOIN (
        -- 미도착 이동 잔량. 도착 창고 기준이다 — 옛 정의는 inbound_plan_items 를 읽어
        -- 출발 창고에 붙였고, 실제 이동 경로를 추적하지 못했다.
        SELECT tol.sku_id, tord.to_warehouse_id AS warehouse_id,
               SUM(tol.shipped_qty - tol.received_qty - tol.lost_qty) as qty
        FROM transfer_order_lines tol
        INNER JOIN transfer_orders tord ON tord.id = tol.transfer_order_id
        WHERE (tol.shipped_qty - tol.received_qty - tol.lost_qty) > 0
        GROUP BY tol.sku_id, tord.to_warehouse_id
    ) transit_out ON s.id = transit_out.sku_id AND w.id = transit_out.warehouse_id
`);

/*───────────────────────────
 * PRODUCT / VARIANT / SKU MAPPING
 *──────────────────────────*/
export const productMatchings = pgTable(
  'product_matchings',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    variantId: uuid('variant_id').notNull(), // PIM의 Variant ID
    masterId: uuid('master_id'), // PIM의 Master ID
    skuGroupId: uuid('sku_group_id').references(() => skuGroups.id, { onDelete: 'set null' }),
    status: matchingStatusEnum('status').notNull().default('pending'), // 매칭 상태 (pending, matched, ignored)
    priority: matchingPriorityEnum('priority').notNull().default('normal'), // 매칭 우선순위
    strategy: matchingStrategyEnum('strategy'), // 매칭 전략 (void, variant, option)
    isResolved: boolean('is_resolved').notNull().default(false), // 매칭이 해결되었는지
    // 재고 정책 필드들 (skus에서 이동)
    preStockSellable: boolean('pre_stock_sellable').notNull().default(true), // 재고 0이어도 선판매 가능한지 여부 (default true로 변경)
    alwaysSellableZeroStock: boolean('always_sellable_zero_stock').notNull().default(false), // 재고 0이어도 항상 판매 가능한 상품 (직배/신상품)

    // isGift 제거 (사은품 속성은 판매주문 라인 등 상위로 이동)

    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    uniqueVariantId: unique().on(t.variantId), // variant당 하나의 매칭만 존재
    idxMasterId: index('idx_product_matchings_master_id').on(t.masterId),
  }),
);

// product_variant_sku_links: variant와 sku의 N:M 관계를 위한 연결 테이블
export const productVariantSkuLinks = pgTable(
  'product_variant_sku_links',
  {
    productMatchingId: uuid('product_matching_id')
      .references(() => productMatchings.id, { onDelete: 'cascade' })
      .notNull(),
    skuId: uuid('sku_id')
      .references(() => skus.id, { onDelete: 'cascade' })
      .notNull(),
    quantity: integer('quantity').notNull().default(1), // 구성 수량 (세트 상품용)
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    pk: primaryKey(t.productMatchingId, t.skuId),
    idxSku: index('idx_product_variant_sku_links_sku').on(t.skuId, t.productMatchingId),
  }),
);

export const productSellableQuantityProjections = pgTable(
  'product_sellable_quantity_projections',
  {
    variantId: uuid('variant_id').primaryKey(),
    masterId: uuid('master_id'),
    versionId: uuid('version_id'),
    matchingId: uuid('matching_id'),
    sellableQuantity: integer('sellable_quantity').notNull().default(0),
    stockBoundQuantity: integer('stock_bound_quantity').notNull().default(0),
    isSellable: boolean('is_sellable').notNull().default(false),
    reason: varchar('reason', { length: 64 }).notNull(),
    // 표시 전용 출시예정일. 여기 담아두는 이유는 변경 감지 때문이다 — 날짜만 고친 경우
    // reason 이 그대로라 이 컬럼이 없으면 "변경 없음"으로 접혀 Medusa 까지 전파되지 않는다.
    comingSoonDate: date('coming_soon_date'),
    inboundDate: date('inbound_date'),
    inboundApproximate: boolean('inbound_approximate').notNull().default(false),
    // comingSoonDate 와 같은 이유로 둔다 — 체크만 바꾸면 reason 이 그대로라 변경 감지에 안 걸린다.
    discontinuing: boolean('discontinuing').notNull().default(false),
    // 같은 이유 — 직배송 여부만 바뀌면 reason 이 그대로다.
    unlimitedStock: boolean('unlimited_stock').notNull().default(false),
    restockCalculatedAt: timestamp('restock_calculated_at', { withTimezone: true }),
    calculatedAt: timestamp('calculated_at', { withTimezone: true }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    idxSellable: index('idx_product_sellable_qty_sellable').on(t.isSellable),
    idxUpdatedAt: index('idx_product_sellable_qty_updated_at').on(t.updatedAt),
    idxRestockDate: index('idx_product_sellable_qty_restock_date')
      .on(t.inboundDate)
      .where(sql`${t.inboundDate} IS NOT NULL`),
    idxRestockUninitialized: index('idx_product_sellable_qty_restock_uninitialized')
      .on(t.variantId)
      .where(sql`${t.restockCalculatedAt} IS NULL`),
  }),
);

/*───────────────────────────
 * ORDER MANAGEMENT
 *──────────────────────────*/
export const manualOrderVendorCategories = pgTable('manual_order_vendor_categories', {
  id: uuid('id').primaryKey().defaultRandom(),
  name: varchar('name', { length: 50 }).notNull().unique(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const manualOrderVendors = pgTable(
  'manual_order_vendors',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    name: varchar('name', { length: 100 }).notNull().unique(),
    categoryId: uuid('category_id').references(() => manualOrderVendorCategories.id, { onDelete: 'set null' }),
    site: varchar('site', { length: 32 }).$type<ManualOrderVendorSite>().notNull().default('etc'),
    siteUrl: varchar('site_url', { length: 500 }).notNull().default(''),
    code: varchar('code', { length: 50 }).notNull().default(''),
    feeRate: numeric('fee_rate', { precision: 5, scale: 2, mode: 'number' }).notNull().default(0),
    loginId: varchar('login_id', { length: 100 }).notNull().default(''),
    memo: text('memo').notNull().default(''),
    columnMapping: jsonb('column_mapping').$type<ManualOrderColumnMapping>(),
    sortOrder: integer('sort_order').notNull().default(0),
    isActive: boolean('is_active').notNull().default(true),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    idxCategory: index('idx_manual_order_vendors_category').on(t.categoryId),
  }),
);

export const manualOrderProductMatches = pgTable(
  'manual_order_product_matches',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    vendorId: uuid('vendor_id')
      .references(() => manualOrderVendors.id, { onDelete: 'restrict' })
      .notNull(),
    sourceName: varchar('source_name', { length: 255 }).notNull(),
    sourceOption: varchar('source_option', { length: 255 }).notNull().default(''),
    variantId: uuid('variant_id').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    uqSource: unique('uq_manual_order_product_matches_source').on(t.vendorId, t.sourceName, t.sourceOption),
  }),
);

// 저장하지 못한 줄의 내용은 개인정보라 남기지 않고 파일 안 주문 수만 남긴다
export const manualOrderInputBatches = pgTable(
  'manual_order_input_batches',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    vendorId: uuid('vendor_id')
      .references(() => manualOrderVendors.id, { onDelete: 'restrict' })
      .notNull(),
    fileName: varchar('file_name', { length: 255 }).notNull(),
    totalCount: integer('total_count').notNull(),
    createdBy: uuid('created_by').notNull(),
    createdByName: varchar('created_by_name', { length: 100 }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    idxCreatedAt: index('idx_manual_order_input_batches_created_at').on(t.createdAt),
  }),
);

// 주문 테이블 추가
export const salesOrders = pgTable(
  'sales_orders',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    channelOrderId: varchar('channel_order_id', { length: 255 }).notNull(), // 채널별 주문 ID
    /**
     * 고객에게 보여주는 주문번호. Medusa 는 `display_id`("3900"), 외부 채널은 채널 주문번호가
     * 곧 고객 주문번호라 굳이 복사하지 않고 NULL 로 둔다 (읽는 쪽이 channelOrderId 로 폴백).
     * `channelOrderId` 가 `order_01J…` 라 CS·검색에서 쓸 수 없어 별도 컬럼으로 스냅샷한다.
     */
    displayOrderNo: varchar('display_order_no', { length: 64 }),
    salesChannel: salesChannelEnum('sales_channel').notNull(),
    status: orderStatusEnum('status').notNull().default('pending'),

    // 고객 정보
    // customerId: storefront 계정의 user id (JWT sub). 비-로그인 채널 (Naver, Coupang)은 NULL.
    // 디지털 ownership grant 및 본인 ownership 조회의 키.
    customerId: uuid('customer_id'),
    customerName: varchar('customer_name', { length: 255 }),
    customerEmail: varchar('customer_email', { length: 255 }),
    customerPhone: varchar('customer_phone', { length: 50 }),

    // 배송 정보
    shippingAddress: json('shipping_address').notNull(), // 배송지 전체 정보
    shippingAddressHash: varchar('shipping_address_hash', { length: 64 }), // 합배송 처리용 해시

    // 금액 정보
    totalAmount: integer('total_amount'), // 총 주문 금액
    shippingFee: integer('shipping_fee').notNull().default(0), // 배송비

    // 합배송 정보
    mergeGroupId: varchar('merge_group_id', { length: 64 }), // 합배송 그룹 ID
    isMerged: boolean('is_merged').notNull().default(false), // 합배송 여부

    // 메모
    memo: text('memo'), // 메모

    // 공동현관 출입 비밀번호 — 크리덴셜이므로 shipping_address 스냅샷에 넣지 않는다.
    // core 가 SoT. 송장 발행 경로와 운영자 정정 API 에서만 읽는다.
    // 배송 완료 시 즉시 파기하며, 미배송 잔류분은 expires_at 기준 배치가 청소한다.
    entrancePassword: text('entrance_password'),
    entrancePasswordExpiresAt: timestamp('entrance_password_expires_at', { withTimezone: true }),

    // 결제 연동
    // Wallet 서비스의 payment intent ID. Medusa 채널 주문의 경우 결제 세션 생성 시 설정.
    // 취소 시 자동 환불 workflow에서 사용. 비-Medusa 채널 또는 레거시 주문은 NULL.
    walletIntentId: varchar('wallet_intent_id', { length: 255 }),

    // 타임스탬프
    orderDate: timestamp('order_date', { withTimezone: true }).notNull(),
    confirmedAt: timestamp('confirmed_at', { withTimezone: true }),
    processedAt: timestamp('processed_at', { withTimezone: true }),

    manualVendorId: uuid('manual_vendor_id').references(() => manualOrderVendors.id, { onDelete: 'restrict' }),
    manualInputBatchId: uuid('manual_input_batch_id').references(() => manualOrderInputBatches.id, {
      onDelete: 'restrict',
    }),
    // 수동 주문을 넣은 작업자 이름(토큰 기준). 차수 없이 넣은 주문의 겹침 안내에 쓴다
    manualCreatedByName: varchar('manual_created_by_name', { length: 100 }),

    // #1247: 줄 예약 상태 스냅샷(`SalesOrderLineReservationState`)을 낼 때마다 오르는 주문별 버전.
    // 쓰는 곳은 발행 폴러(`LineStatePublisher`) 하나다 — 바뀐 쪽은 `sales_order_line_state_marks` 에 표시만 한다.
    lineStateVersion: integer('line_state_version').notNull().default(0),

    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    uniqueChannelOrder: unique().on(t.salesChannel, t.channelOrderId), // 채널별 주문 ID 유니크
    idxOrderDate: index('idx_sales_orders_order_date').on(t.orderDate), // 주문내역/통계의 주 기간필터
    // 주문번호 검색은 기간 조건을 빼고 도는 등호 조회다 — 인덱스가 없으면 전체 스캔이 된다.
    idxDisplayOrderNo: index('idx_sales_orders_display_order_no').on(t.displayOrderNo),
    idxCreatedAt: index('idx_sales_orders_created_at').on(t.createdAt),
    idxManualVendor: index('idx_sales_orders_manual_vendor').on(t.manualVendorId),
    idxManualInputBatch: index('idx_sales_orders_manual_input_batch').on(t.manualInputBatchId),
    idxCustomerRelated: index('idx_sales_orders_related_customer')
      .on(t.customerId)
      .where(sql`${t.customerId} IS NOT NULL`),
    idxPhoneRelated: index('idx_sales_orders_related_phone').on(ownPhoneSql(sql`${t.customerPhone}`)),
  }),
);

/**
 * 줄 상태가 바뀐 판매주문 표시 (#1247). 예약·출고·전달·취소 트랜잭션이 행 하나를 INSERT 만 한다 —
 * `sales_orders` 행을 잠그지 않아, FO 를 먼저 잠근 경로와 판매주문을 먼저 잠근 경로(취소) 사이에 잠금 순서가 뒤집히지 않는다.
 * 같은 이유로 `sales_orders` 에 FK 를 걸지 않는다(FK 검사가 그 행에 KEY SHARE 잠금을 잡아 `FOR UPDATE` 와 부딪힌다).
 * 발행 폴러가 주문의 표시를 모아 버전을 올리고 스냅샷을 낸 뒤, 그때 본 표시까지만 지운다.
 */
export const salesOrderLineStateMarks = pgTable(
  'sales_order_line_state_marks',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    salesOrderId: uuid('sales_order_id').notNull(),
    markedAt: timestamp('marked_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    idxSalesOrder: index('idx_sales_order_line_state_marks_sales_order').on(t.salesOrderId),
  }),
);

export const deliveryMessagePhrases = pgTable('delivery_message_phrases', {
  id: uuid('id').primaryKey().defaultRandom(),
  phrase: varchar('phrase', { length: 30 }).notNull().unique(),
  createdBy: uuid('created_by'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const salesOrderExports = pgTable(
  'sales_order_exports',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    requestedBy: uuid('requested_by').notNull(),
    filter: jsonb('filter').$type<SalesOrderExportFilter>().notNull(),
    scope: varchar('scope', { length: 16 }).$type<'filter' | 'selected'>().notNull(),
    salesOrderIds: uuid('sales_order_ids').array().notNull(),
    // 고른 줄만 내려받는 작업의 대상. 없으면 주문의 모든 줄
    salesOrderLineIds: uuid('sales_order_line_ids').array(),
    orderCount: integer('order_count').notNull(),
    status: varchar('status', { length: 16 }).$type<'ready' | 'downloaded'>().notNull().default('ready'),
    downloadedAt: timestamp('downloaded_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    idxRequestedByCreatedAt: index('idx_sales_order_exports_requested_by_created_at').on(t.requestedBy, t.createdAt),
    ckScope: check('ck_sales_order_exports_scope', sql`${t.scope} IN ('filter', 'selected')`),
    ckStatus: check('ck_sales_order_exports_status', sql`${t.status} IN ('ready', 'downloaded')`),
  }),
);

// 주문 상품 테이블 추가
export const salesOrderLines = pgTable(
  'sales_order_lines',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    salesOrderId: uuid('sales_order_id')
      .references(() => salesOrders.id, { onDelete: 'cascade' })
      .notNull(),
    variantId: uuid('variant_id').notNull(), // PIM의 Variant ID
    // #1063: 이 라인에 적용할 SKU 구성을 굳혔는지·누가 굳혔는지. NULL 이면 아직 현재 상품매칭을 따른다.
    // 구성 행은 sales_order_line_compositions 에 있고, 출처가 있으면 행이 1개 이상이다(LineCompositionManager 만 쓴다).
    compositionSource: varchar('composition_source', { length: 16 }).$type<'matching' | 'operator'>(),
    compositionSetAt: timestamp('composition_set_at', { withTimezone: true }),
    compositionSetBy: uuid('composition_set_by'),
    almondDesignId: uuid('almond_design_id'),
    printFileId: uuid('print_file_id'),
    addonGroupKey: uuid('addon_group_key'),
    addonOfKey: uuid('addon_of_key'),

    productName: varchar('product_name', { length: 255 }).notNull(),
    quantity: integer('quantity').notNull(),
    unitPrice: integer('unit_price'), // 단가
    totalPrice: integer('total_price'), // 총 가격

    // 이행 의도(물리/디지털). 디지털 라인은 물리 출고(FO) 대상에서 제외된다.
    // nullable — 미지정(기존 데이터/외부 채널)은 물리로 간주.
    fulfillmentKind: varchar('fulfillment_kind', { length: 16 }), // 'physical' | 'digital' | null
    requiresShipping: boolean('requires_shipping'), // null = 물리로 간주

    // TODO(outbound-v2-contract Task 25): trusted post-cutover channel orders require channelOrderItemId.
    channelOrderItemId: varchar('channel_order_item_id', { length: 255 }),
    channelProductId: varchar('channel_product_id', { length: 255 }),
    /** 교환 대체 줄이면 그 교환의 반품 줄(K8 PR11). 일반 줄은 null. 반품 줄마다 대체 줄은 하나뿐이다 */
    // customer_return_lines 가 이 표를 다시 가리킨다 — 반환 타입을 적지 않으면 두 표의 추론이 서로를 기다리다
    // 검사 순서에 따라 any 로 무너진다(로컬 0, CI 에서만 TS2339). 같은 표의 다른 순환 참조와 같은 꼴
    exchangeReturnLineId: uuid('exchange_return_line_id').references((): AnyPgColumn => customerReturnLines.id, {
      onDelete: 'restrict',
    }),
    /** 보낼 것 더하기(CS 허브 PR2c)로 core 가 더한 0원 줄의 사유. 일반·교환 줄은 null */
    extraSendReason: varchar('extra_send_reason', { length: 16 }).$type<ExtraSendReason>(),
    /** 재발송(missing·damaged)이면 다시 보낸 원래 줄. 그 밖은 null */
    // 자기 표를 가리킨다 — 반환 타입을 적어 추론 순환을 막는다. ON DELETE 기본(NO ACTION): 주문 cascade 삭제가 같은 문장에서 둘 다 지운다
    resendOfLineId: uuid('resend_of_line_id').references((): AnyPgColumn => salesOrderLines.id),

    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    idxResendOf: index('idx_sales_order_lines_resend_of')
      .on(t.resendOfLineId)
      .where(sql`${t.resendOfLineId} IS NOT NULL`),
    extraSendCheck: check(
      'ck_sales_order_lines_extra_send',
      sql`
    (${t.extraSendReason} IS NULL AND ${t.resendOfLineId} IS NULL)
    OR (${t.extraSendReason} IN ('missing', 'damaged') AND ${t.resendOfLineId} IS NOT NULL AND ${t.exchangeReturnLineId} IS NULL)
    OR (${t.extraSendReason} IN ('sample', 'service') AND ${t.resendOfLineId} IS NULL AND ${t.exchangeReturnLineId} IS NULL)`,
    ),
    idxSalesOrderId: index('idx_sales_order_lines_sales_order_id').on(t.salesOrderId), // EXISTS/조인 주문별 라인 조회
    idxVariant: index('idx_sales_order_lines_variant').on(t.variantId),
    idxChannelOrderItem: index('idx_sales_order_lines_channel_order_item').on(t.channelOrderItemId),
    idxChannelProduct: index('idx_sales_order_lines_channel_product').on(t.channelProductId),
    uqSalesOrderChannelItem: uniqueIndex('uq_sales_order_lines_order_channel_item')
      .on(t.salesOrderId, t.channelOrderItemId)
      .where(sql`${t.channelOrderItemId} IS NOT NULL`),
    uqExchangeReturnLine: uniqueIndex('uq_sales_order_lines_exchange_return_line')
      .on(t.exchangeReturnLineId)
      .where(sql`${t.exchangeReturnLineId} IS NOT NULL`),
    compositionSourceCheck: check(
      'sales_order_lines_composition_source_check',
      sql`${t.compositionSource} IN ('matching', 'operator')`,
    ),
  }),
);

/**
 * 판매주문 라인의 «적용 구성»(SKU × 판매 1개당 수량). 출처는 sales_order_lines.composition_source(#1063 스펙 §4).
 * 현재 값만 든다 — 바뀐 이력은 sales_order_amendments 가 든다.
 */
export const salesOrderLineCompositions = pgTable(
  'sales_order_line_compositions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    salesOrderLineId: uuid('sales_order_line_id')
      .references(() => salesOrderLines.id, { onDelete: 'cascade' })
      .notNull(),
    skuId: uuid('sku_id')
      .references(() => skus.id, { onDelete: 'restrict' })
      .notNull(),
    qtyPerUnit: integer('qty_per_unit').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    // (라인, SKU) 유일 — 라인별 조회도 이 인덱스의 앞 칸으로 탄다
    uqLineSku: unique('uq_sales_order_line_compositions_line_sku').on(t.salesOrderLineId, t.skuId),
    ckQtyPerUnitPositive: check('ck_sales_order_line_compositions_qty_per_unit_positive', sql`${t.qtyPerUnit} > 0`),
  }),
);

export const customerReturnStatusEnum = pgEnum('customer_return_status', [
  'expected',
  'arrived',
  'inspected',
  'held',
  'refund_pending',
  'settled',
  'cancelled',
]);

/** 반품인지 교환인지(K8 PR11). 교환은 회수 뒤 환불 대신 대체 품목을 다시 보낸다 */
export const customerReturnKindEnum = pgEnum('customer_return_kind', ['return', 'exchange']);

/** 값은 packages/event-contracts 의 CUSTOMER_RETURN_REASONS 와 같아야 한다(스펙이 지킨다). */
export const customerReturnReasonEnum = pgEnum('customer_return_reason', [
  'change_of_mind',
  'defective',
  'not_as_described',
  'wrong_item',
  'damaged_in_shipping',
  'other',
]);

/**
 * 반품 예정 기록(K8 PR5). 채널 반품 «확정» 사실(Medusa 반품 확정)이 만든다.
 * 도착·검수·환불은 이 행의 status 가 따라가며, 수량 사실(K6)은 expected~refund_pending 을 «예정 수량»으로 읽는다.
 */
export const customerReturns = pgTable(
  'customer_returns',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    salesOrderId: uuid('sales_order_id')
      .references(() => salesOrders.id, { onDelete: 'restrict' })
      .notNull(),
    channelReturnId: varchar('channel_return_id', { length: 255 }).notNull(),
    channelRequestId: varchar('channel_request_id', { length: 255 }).notNull(),
    status: customerReturnStatusEnum('status').notNull().default('expected'),
    kind: customerReturnKindEnum('kind').notNull().default('return'),
    /** 교환 상자를 연 시각·사람(K8 PR11) — 열기 전엔 null. 열린 교환은 취소하지 않는다 */
    exchangeReleasedAt: timestamp('exchange_released_at', { withTimezone: true }),
    exchangeReleasedBy: uuid('exchange_released_by'),
    reason: customerReturnReasonEnum('reason').notNull(),
    note: text('note'),
    feeBearer: varchar('fee_bearer', { length: 16 }).notNull(),
    requestedBy: varchar('requested_by', { length: 16 }).notNull(),
    windowOverrideReason: text('window_override_reason'),
    requestedAt: timestamp('requested_at', { withTimezone: true }).notNull(),
    cancelledAt: timestamp('cancelled_at', { withTimezone: true }),
    /** 받은 창고 — 첫 도착이 정하고, 이후 도착은 같은 창고여야 한다(K8 PR6) */
    warehouseId: uuid('warehouse_id').references(() => warehouses.id, { onDelete: 'restrict' }),
    /** 공급처 배송 반품의 목적지 — 신청 때 정하고, 모르면 도착 전에 직원이 지정한다. */
    destinationWarehouseId: uuid('destination_warehouse_id').references(() => warehouses.id, { onDelete: 'restrict' }),
    arrivedAt: timestamp('arrived_at', { withTimezone: true }),
    inspectedAt: timestamp('inspected_at', { withTimezone: true }),
    inspectedBy: varchar('inspected_by', { length: 255 }),
    settledAt: timestamp('settled_at', { withTimezone: true }),
    /** 정산 진행 기록(명령 발행·실패 사실) */
    settlement: jsonb('settlement').$type<CustomerReturnSettlement>(),
    /** 정산 결과(환불액·차감) */
    settlementOutcome: jsonb('settlement_outcome').$type<CustomerReturnSettlementOutcome>(),
    /** 선환불(수령 없이 RETURN 환불) 진행 기록·결과(K8 PR6b) */
    prepayment: jsonb('prepayment').$type<CustomerReturnPrepayment>(),
    /** CS 결정 — 미도착 닫기·보류 차감(K8 PR6b) */
    csResolution: jsonb('cs_resolution').$type<CustomerReturnCsResolution>(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    uqChannelReturn: unique('uq_customer_returns_channel_return').on(t.channelReturnId),
    idxSalesOrder: index('idx_customer_returns_sales_order').on(t.salesOrderId),
    ckFeeBearer: check('ck_customer_returns_fee_bearer', sql`${t.feeBearer} IN ('customer', 'seller')`),
    ckRequestedBy: check('ck_customer_returns_requested_by', sql`${t.requestedBy} IN ('customer', 'operator')`),
  }),
);

export const customerReturnPickupStatusEnum = pgEnum('customer_return_pickup_status', [
  'pending',
  'reserved',
  'failed',
  'void',
  'cancel_pending',
  'cancelled',
]);

/**
 * 반품 회수 예약(K8 PR9). 한진 회수(R) 접수·취소의 진행 기록이다.
 * id 는 앱이 준다 — cust_ord_no 가 id 에서 파생되므로 삽입 전에 번호가 필요하다.
 * 한 반품의 활성 행(pending·reserved·cancel_pending)은 하나뿐이고, 다시 접수는 새 행 = 새 번호다.
 */
export const customerReturnPickups = pgTable(
  'customer_return_pickups',
  {
    id: uuid('id').primaryKey(),
    customerReturnId: uuid('customer_return_id')
      .references(() => customerReturns.id, { onDelete: 'cascade' })
      .notNull(),
    carrier: carrierEnum('carrier').notNull(),
    custOrdNo: varchar('cust_ord_no', { length: 30 }).notNull().unique(),
    status: customerReturnPickupStatusEnum('status').notNull().default('pending'),
    waybillNo: varchar('waybill_no', { length: 32 }),
    originalWaybillNo: varchar('original_waybill_no', { length: 32 }),
    attempts: integer('attempts').notNull().default(0),
    lastError: text('last_error'),
    nextAttemptAt: timestamp('next_attempt_at', { withTimezone: true }),
    leaseUntil: timestamp('lease_until', { withTimezone: true }),
    reservedAt: timestamp('reserved_at', { withTimezone: true }),
    pickedUpAt: timestamp('picked_up_at', { withTimezone: true }),
    cancelledAt: timestamp('cancelled_at', { withTimezone: true }),
    /** null = 시스템(접수가 자동으로 만든 행) */
    createdBy: varchar('created_by', { length: 255 }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    uqActive: uniqueIndex('uq_customer_return_pickups_active')
      .on(t.customerReturnId)
      .where(sql`${t.status} IN ('pending', 'reserved', 'cancel_pending')`),
    uqWaybill: uniqueIndex('uq_customer_return_pickups_waybill')
      .on(t.waybillNo)
      .where(sql`${t.waybillNo} IS NOT NULL`),
    idxDue: index('idx_customer_return_pickups_due').on(t.status, t.nextAttemptAt),
  }),
);

export const customerReturnLines = pgTable(
  'customer_return_lines',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    customerReturnId: uuid('customer_return_id')
      .references(() => customerReturns.id, { onDelete: 'cascade' })
      .notNull(),
    salesOrderLineId: uuid('sales_order_line_id')
      .references(() => salesOrderLines.id, { onDelete: 'restrict' })
      .notNull(),
    channelOrderItemId: varchar('channel_order_item_id', { length: 255 }).notNull(),
    quantity: integer('quantity').notNull(),
    /** CS 가 «안 왔다»로 닫은 수량(K8 PR6b) — K6 는 quantity - missing_qty 를 읽는다 */
    missingQty: integer('missing_qty').notNull().default(0),
  },
  (t) => ({
    uqReturnLine: unique('uq_customer_return_lines_return_line').on(t.customerReturnId, t.salesOrderLineId),
    idxSalesOrderLine: index('idx_customer_return_lines_sales_order_line').on(t.salesOrderLineId),
    ckQuantityPositive: check('ck_customer_return_lines_quantity_positive', sql`${t.quantity} > 0`),
    ckMissingQtyRange: check(
      'ck_customer_return_lines_missing_qty_range',
      sql`${t.missingQty} >= 0 and ${t.missingQty} <= ${t.quantity}`,
    ),
  }),
);

/**
 * 반품 줄 × 굳은 구성 SKU (K8 PR6 N3). expected_qty = 반품 줄 수량 × qty_per_unit.
 * 검수 결과 세 칸은 검수 전 모두 null, 검수 뒤 모두 0 이상.
 */
export const customerReturnItems = pgTable(
  'customer_return_items',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    customerReturnLineId: uuid('customer_return_line_id')
      .references(() => customerReturnLines.id, { onDelete: 'cascade' })
      .notNull(),
    skuId: uuid('sku_id')
      .references(() => skus.id, { onDelete: 'restrict' })
      .notNull(),
    qtyPerUnit: integer('qty_per_unit').notNull(),
    expectedQty: integer('expected_qty').notNull(),
    acceptedQty: integer('accepted_qty'),
    rejectedQty: integer('rejected_qty'),
    heldQty: integer('held_qty'),
  },
  (t) => ({
    uqLineSku: unique('uq_customer_return_items_line_sku').on(t.customerReturnLineId, t.skuId),
    ckExpectedPositive: check('ck_customer_return_items_expected_qty_positive', sql`${t.expectedQty} > 0`),
    ckInspectionAllOrNone: check(
      'ck_customer_return_items_inspection_all_or_none',
      sql`(${t.acceptedQty} IS NULL AND ${t.rejectedQty} IS NULL AND ${t.heldQty} IS NULL) OR (${t.acceptedQty} >= 0 AND ${t.rejectedQty} >= 0 AND ${t.heldQty} >= 0)`,
    ),
  }),
);

/** 반품 도착 기록 (K8 PR6 N4). 도착 수량 = 항목별 이 행들의 합. 멱등은 idempotency_key unique 가 진다. */
export const customerReturnArrivals = pgTable(
  'customer_return_arrivals',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    customerReturnItemId: uuid('customer_return_item_id')
      .references(() => customerReturnItems.id, { onDelete: 'cascade' })
      .notNull(),
    quantity: integer('quantity').notNull(),
    idempotencyKey: varchar('idempotency_key', { length: 255 }).notNull().unique(),
    stockEventId: uuid('stock_event_id'),
    arrivedBy: varchar('arrived_by', { length: 255 }),
    arrivedAt: timestamp('arrived_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    idxItem: index('idx_customer_return_arrivals_item').on(t.customerReturnItemId),
    ckQuantityPositive: check('ck_customer_return_arrivals_quantity_positive', sql`${t.quantity} > 0`),
  }),
);

// 주문 이벤트 로그 테이블 추가
export const orderEvents = pgTable('order_events', {
  id: uuid('id').primaryKey().defaultRandom(),
  eventId: varchar('event_id', { length: 255 }).notNull().unique(), // 멱등성 체크용
  orderId: uuid('order_id')
    .references(() => salesOrders.id, { onDelete: 'cascade' })
    .notNull(),
  eventType: eventTypeOrderEnum('event_type').notNull(),
  payload: json('payload').notNull(), // 이벤트 데이터
  processedAt: timestamp('processed_at', { withTimezone: true }).notNull().defaultNow(),

  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const businessLinks = pgTable(
  'business_links',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    sourceType: varchar('source_type', { length: 64 }).notNull(),
    sourceId: uuid('source_id'),
    sourceExternalRef: varchar('source_external_ref', { length: 255 }),
    targetType: varchar('target_type', { length: 64 }).notNull(),
    targetId: uuid('target_id'),
    targetExternalRef: varchar('target_external_ref', { length: 255 }),
    relationName: varchar('relation_name', { length: 96 }).notNull(),
    metadata: jsonb('metadata')
      .notNull()
      .default(sql`'{}'::jsonb`),
    occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull().defaultNow(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    idxSourceId: index('idx_business_links_source_id').on(t.sourceType, t.sourceId),
    idxSourceExternalRef: index('idx_business_links_source_external_ref').on(t.sourceType, t.sourceExternalRef),
    idxTargetId: index('idx_business_links_target_id').on(t.targetType, t.targetId),
    idxTargetExternalRef: index('idx_business_links_target_external_ref').on(t.targetType, t.targetExternalRef),
    idxRelationName: index('idx_business_links_relation_name').on(t.relationName),
    idxOccurredAt: index('idx_business_links_occurred_at').on(t.occurredAt),
    sourceReferenceRequired: check(
      'business_links_source_ref_required',
      sql`${t.sourceId} IS NOT NULL OR ${t.sourceExternalRef} IS NOT NULL`,
    ),
    targetReferenceRequired: check(
      'business_links_target_ref_required',
      sql`${t.targetId} IS NOT NULL OR ${t.targetExternalRef} IS NOT NULL`,
    ),
  }),
);

export const salesOrderAmendments = pgTable(
  'sales_order_amendments',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    salesOrderId: uuid('sales_order_id')
      .references(() => salesOrders.id, { onDelete: 'cascade' })
      .notNull(),
    amendmentKind: varchar('amendment_kind', { length: 32 }).$type<'commercial' | 'fulfillment_only'>().notNull(),
    decision: varchar('decision', { length: 32 }).notNull().default('approved'),
    reasonCode: varchar('reason_code', { length: 96 }),
    note: text('note'),
    deltas: jsonb('deltas').notNull(),
    metadata: jsonb('metadata')
      .notNull()
      .default(sql`'{}'::jsonb`),
    // #1016 판단 6: 채널 변경과 운영자 수정을 함께 담는 단일 변경 기록. `decision` 은 운영자 승인 축, `status` 는 적용 축이다.
    origin: varchar('origin', { length: 16 }).$type<'channel' | 'operator'>().notNull().default('operator'),
    // requested·rejected: 채널 주문 취소 요청의 옛 흐름(#1016 35번) 역사 값 — PR 6 이 쓰는 코드를 걷었다. 값·check·유니크 인덱스 제거는 contract phase(deploy → migrate).
    status: varchar('status', { length: 16 })
      .$type<'applied' | 'pending' | 'superseded' | 'dismissed' | 'requested' | 'settling' | 'rejected'>()
      .notNull()
      .default('pending'),
    sourceEventId: varchar('source_event_id', { length: 255 }),
    supersededById: uuid('superseded_by_id').references((): AnyPgColumn => salesOrderAmendments.id, {
      onDelete: 'set null',
    }),
    // #1016 6번 행: 운영자가 «어긋난 채 둔다»고 닫은 채널 행. 이 행의 pending 델타와 똑같은 차이는 다시 띄우지 않는다.
    dismissedAt: timestamp('dismissed_at', { withTimezone: true }),
    dismissedBy: uuid('dismissed_by'),
    dismissNote: text('dismiss_note'),
    // 마지막 «다시 확인»(ResyncChannelOrder 명령) 시각. 결과는 돌아오지 않으므로 화면이 이 시각을 보여 준다.
    resyncRequestedAt: timestamp('resync_requested_at', { withTimezone: true }),
    createdBy: uuid('created_by'),
    occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull().defaultNow(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    idxSalesOrderId: index('idx_sales_order_amendments_sales_order_id').on(t.salesOrderId),
    idxAmendmentKind: index('idx_sales_order_amendments_kind').on(t.amendmentKind),
    idxOccurredAt: index('idx_sales_order_amendments_occurred_at').on(t.occurredAt),
    amendmentKindCheck: check(
      'sales_order_amendments_kind_check',
      sql`${t.amendmentKind} IN ('commercial', 'fulfillment_only')`,
    ),
    decisionCheck: check(
      'sales_order_amendments_decision_check',
      sql`${t.decision} IN ('approved', 'rejected', 'pending')`,
    ),
    deltasArrayCheck: check('sales_order_amendments_deltas_array_check', sql`jsonb_typeof(${t.deltas}) = 'array'`),
    uqSourceEventId: uniqueIndex('uq_sales_order_amendments_source_event_id')
      .on(t.sourceEventId)
      .where(sql`${t.sourceEventId} IS NOT NULL`),
    idxPendingList: index('idx_sales_order_amendments_status_origin_occurred').on(t.status, t.origin, t.occurredAt),
    originCheck: check('sales_order_amendments_origin_check', sql`${t.origin} IN ('channel', 'operator')`),
    statusCheck: check(
      'sales_order_amendments_status_check',
      sql`${t.status} IN ('applied', 'pending', 'superseded', 'dismissed', 'requested', 'settling', 'rejected')`,
    ),
    // 옛 흐름의 «한 주문에 열린 취소 요청 하나»(역사). 쓰는 코드 없음 — contract phase 에서 지운다.
    uqOpenCancelRequest: uniqueIndex('uq_sales_order_amendments_open_cancel_request')
      .on(t.salesOrderId)
      .where(sql`${t.status} = 'requested'`),
  }),
);

export const salesOrderCancellations = pgTable(
  'sales_order_cancellations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    salesOrderId: uuid('sales_order_id')
      .references(() => salesOrders.id, { onDelete: 'cascade' })
      .notNull(),
    cancellationScope: varchar('cancellation_scope', { length: 32 })
      .$type<'full' | 'partial'>()
      .notNull()
      .default('full'),
    status: varchar('status', { length: 32 }).$type<'applied'>().notNull().default('applied'),
    reasonCode: varchar('reason_code', { length: 96 }),
    reasonDetail: text('reason_detail'),
    cancelledBy: varchar('cancelled_by', { length: 128 }),
    effects: jsonb('effects')
      .notNull()
      .default(sql`'[]'::jsonb`),
    metadata: jsonb('metadata')
      .notNull()
      .default(sql`'{}'::jsonb`),
    occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull().defaultNow(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    idxSalesOrderId: index('idx_sales_order_cancellations_sales_order_id').on(t.salesOrderId),
    idxScope: index('idx_sales_order_cancellations_scope').on(t.cancellationScope),
    idxOccurredAt: index('idx_sales_order_cancellations_occurred_at').on(t.occurredAt),
    uniqueFullCancellation: uniqueIndex('uniq_sales_order_full_cancellation')
      .on(t.salesOrderId)
      .where(sql`${t.cancellationScope} = 'full'`),
    cancellationScopeCheck: check(
      'sales_order_cancellations_scope_check',
      sql`${t.cancellationScope} IN ('full', 'partial')`,
    ),
    statusCheck: check('sales_order_cancellations_status_check', sql`${t.status} IN ('applied')`),
    effectsArrayCheck: check(
      'sales_order_cancellations_effects_array_check',
      sql`jsonb_typeof(${t.effects}) = 'array'`,
    ),
  }),
);

/** 취소가 출고 전에 닿았는지 후에 닿았는지 — 라인 수량 사실의 갈래. */
export type CancellationShipmentPhase = 'before_shipment' | 'after_shipment';

/** 취소 한 건이 어느 판매주문 라인에서 몇 개를 어느 갈래로 뺐는지 (K6). */
export const salesOrderCancellationLines = pgTable(
  'sales_order_cancellation_lines',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    cancellationId: uuid('cancellation_id')
      .references(() => salesOrderCancellations.id, { onDelete: 'cascade' })
      .notNull(),
    salesOrderId: uuid('sales_order_id')
      .references(() => salesOrders.id, { onDelete: 'cascade' })
      .notNull(),
    salesOrderLineId: uuid('sales_order_line_id')
      .references(() => salesOrderLines.id, { onDelete: 'cascade' })
      .notNull(),
    quantity: integer('quantity').notNull(),
    shipmentPhase: varchar('shipment_phase', { length: 32 }).$type<CancellationShipmentPhase>().notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    uqCancellationLinePhase: uniqueIndex('uniq_sales_order_cancellation_lines_cancellation_line_phase').on(
      t.cancellationId,
      t.salesOrderLineId,
      t.shipmentPhase,
    ),
    idxLine: index('idx_sales_order_cancellation_lines_line').on(t.salesOrderLineId),
    idxOrder: index('idx_sales_order_cancellation_lines_order').on(t.salesOrderId),
    ckQuantityPositive: check('ck_sales_order_cancellation_lines_quantity_positive', sql`${t.quantity} > 0`),
    ckPhase: check(
      'ck_sales_order_cancellation_lines_phase',
      sql`${t.shipmentPhase} IN ('before_shipment', 'after_shipment')`,
    ),
  }),
);

// 합배송 그룹 테이블 추가
export const mergeGroups = pgTable('merge_groups', {
  id: varchar('id', { length: 64 }).primaryKey(), // G-{sequence} 형태
  customerEmail: varchar('customer_email', { length: 255 }).notNull(),
  shippingAddressHash: varchar('shipping_address_hash', { length: 64 }).notNull(),
  totalShippingFee: integer('total_shipping_fee').notNull().default(0),
  orderCount: integer('order_count').notNull().default(0),

  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

// Fulfillment Orders (FO)
export const fulfillmentOrders = pgTable(
  'fulfillment_orders',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    salesOrderId: uuid('sales_order_id').references(() => salesOrders.id, { onDelete: 'cascade' }),
    warehouseId: uuid('warehouse_id').references(() => warehouses.id, { onDelete: 'set null' }),
    ownerId: uuid('owner_id').references(() => holders.id, { onDelete: 'set null' }),
    status: fulfillmentStatusEnum('status').notNull().default('created'),

    // 출고 관련 필드들 (batchId 는 Task 25 contract 에서 제거 — FO↔batch 링크 은퇴, batch 단위는 shipment)
    fulfillmentMode: fulfillmentModeEnum('fulfillment_mode'),
    priority: taskPriorityEnum('priority').notNull().default('normal'),
    // 발송 보류는 재고 배정 순위와 독립이다. 과거 시각은 감사 이력에 남고, 읽을 때 현재 시각으로 효력을 판정한다.
    shipHoldUntil: timestamp('ship_hold_until', { withTimezone: true }),
    shipHoldReason: varchar('ship_hold_reason', { length: 500 }),
    shipHoldSetAt: timestamp('ship_hold_set_at', { withTimezone: true }),

    // 수량 관련 필드들
    totalItems: integer('total_items').notNull().default(0),
    totalQty: integer('total_qty').notNull().default(0),
    totalReservedQty: integer('total_reserved_qty').notNull().default(0),
    reservationFailureReason: text('reservation_failure_reason'),
    reservationFailureDetails: jsonb('reservation_failure_details'),

    // 타임스탬프 필드들
    allocatedAt: timestamp('allocated_at', { withTimezone: true }),
    shippedAt: timestamp('shipped_at', { withTimezone: true }),
    canceledAt: timestamp('canceled_at', { withTimezone: true }),

    shippingAddress: json('shipping_address'),

    // TODO: 송화인(발송인) 정보 추가 필요
    // - 주문 출고 시 salesOrder.channelId로 PIM의 channel 조회
    // - channel.config.sender가 있으면 senderAddress로 사용
    // - sender 구조: { name, phone, zipcode, address, detailAddress }
    // 예: senderAddress: json('sender_address'),

    labelNo: varchar('label_no', { length: 64 }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    // SO:FO 0..1:0..1 강제. standalone/보상 FO(salesOrderId=null)는 자연 제외.
    uqSalesOrder: uniqueIndex('uq_fulfillment_orders_sales_order')
      .on(t.salesOrderId)
      .where(sql`${t.salesOrderId} IS NOT NULL`),
  }),
);

/**
 * 입점사(suppliers)에 넘긴 직배 라인의 취소가 입점사에 알릴 한 줄(K7 PR5 D5 → K3 PR6 에서 입점사 단위로).
 * 행은 취소 명령이 취소와 같은 트랜잭션에 쓴다. order_cancellation_id 는 FK 가 없다 — 취소 행과 같은 id 를
 * 명령에 먼저 넘겨 쓰는 약한 참조다(N24).
 */
export const directShipCancelNotices = pgTable(
  'direct_ship_cancel_notices',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orderCancellationId: uuid('order_cancellation_id').notNull(),
    salesOrderId: uuid('sales_order_id')
      .references(() => salesOrders.id)
      .notNull(),
    fulfillmentOrderId: uuid('fulfillment_order_id')
      .references(() => fulfillmentOrders.id)
      .notNull(),
    fulfillmentOrderItemId: uuid('fulfillment_order_item_id')
      .references(() => fulfillmentOrderItems.id)
      .notNull(),
    // 입점사(suppliers) 하나. 옛 직배(holders) 칸은 K3 PR 8 이 걷었다.
    supplierId: uuid('supplier_id')
      .references(() => suppliers.id)
      .notNull(),
    salesOrderLineId: varchar('sales_order_line_id', { length: 255 }),
    skuId: uuid('sku_id')
      .references(() => skus.id)
      .notNull(),
    canceledQty: integer('canceled_qty').notNull(),
    cancellationScope: varchar('cancellation_scope', { length: 32 }).$type<'full' | 'partial'>().notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    notifiedAt: timestamp('notified_at', { withTimezone: true }),
    notifiedBy: varchar('notified_by', { length: 255 }),
  },
  (t) => ({
    uqCancellationItem: unique('uq_direct_ship_cancel_notices_cancellation_item').on(
      t.orderCancellationId,
      t.fulfillmentOrderItemId,
    ),
    canceledQtyCheck: check('direct_ship_cancel_notices_canceled_qty_check', sql`${t.canceledQty} > 0`),
    scopeCheck: check('direct_ship_cancel_notices_scope_check', sql`${t.cancellationScope} IN ('full', 'partial')`),
    idxPendingSupplier: index('idx_direct_ship_cancel_notices_pending_supplier')
      .on(t.supplierId, t.createdAt)
      .where(sql`${t.notifiedAt} IS NULL`),
  }),
);

export const fulfillmentOrderCreationBacklogs = pgTable(
  'fulfillment_order_creation_backlogs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    salesOrderId: uuid('sales_order_id')
      .references(() => salesOrders.id, { onDelete: 'cascade' })
      .notNull(),
    fulfillmentOrderId: uuid('fulfillment_order_id').references(() => fulfillmentOrders.id, { onDelete: 'set null' }),
    status: fulfillmentOrderCreationBacklogStatusEnum('status').notNull().default('pending'),
    waitingVariantIds: jsonb('waiting_variant_ids')
      .notNull()
      .default(sql`'[]'::jsonb`),
    failureReason: varchar('failure_reason', { length: 128 }),
    failureDetails: jsonb('failure_details'),
    attempts: integer('attempts').notNull().default(0),
    nextAttemptAt: timestamp('next_attempt_at', { withTimezone: true }).notNull().defaultNow(),
    lockedAt: timestamp('locked_at', { withTimezone: true }),
    completedAt: timestamp('completed_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    uniqueSalesOrder: unique().on(t.salesOrderId),
    idxStatusNextAttempt: index('idx_fo_creation_backlogs_status_next_attempt').on(t.status, t.nextAttemptAt),
    idxFulfillmentOrder: index('idx_fo_creation_backlogs_fulfillment_order').on(t.fulfillmentOrderId),
    idxWaitingVariantIds: index('idx_fo_creation_backlogs_waiting_variant_ids').using('gin', t.waitingVariantIds),
  }),
);

/**
 * 정체 보드 진행 투영 (스펙 docs/superpowers/specs/2026-10-06-order-stall-board-design.md §5).
 * 판매주문당 한 행. 1분 크론(order-progress-refresh)만 쓴다 — 원천은 판매주문·FO·상자·송장·작업 항목이고
 * 이 테이블은 그 판정 결과의 캐시이자 «단계에 들어온 시각»의 유일한 기록이다.
 * stage·outcome 은 varchar 다(pgEnum 은 값을 더할 때마다 마이그가 필요하다). 값 목록은 order-progress.thresholds.ts.
 */
export const orderProgress = pgTable(
  'order_progress',
  {
    salesOrderId: uuid('sales_order_id')
      .primaryKey()
      .references(() => salesOrders.id, { onDelete: 'cascade' }),
    salesChannel: salesChannelEnum('sales_channel').notNull(),
    orderedAt: timestamp('ordered_at', { withTimezone: true }).notNull(),
    // NULL = 종료(outcome 이 있다)
    stage: varchar('stage', { length: 32 }),
    state: varchar('state', { length: 64 }),
    // 갇힘 판정은 이 칸만 본다. 단계가 같으면 세부 상태가 바뀌어도 그대로 둔다(스펙 D5).
    stageEnteredAt: timestamp('stage_entered_at', { withTimezone: true }).notNull(),
    // NULL = 진행 중
    outcome: varchar('outcome', { length: 32 }),
    closedAt: timestamp('closed_at', { withTimezone: true }),
    evaluatedAt: timestamp('evaluated_at', { withTimezone: true }).notNull(),
  },
  (t) => ({
    // 요약 집계·단계별 체류순 목록·갇힘 필터를 이 하나가 받는다(스펙 §5.1).
    idxOrderProgressOpenStage: index('idx_order_progress_open_stage')
      .on(t.stage, t.stageEnteredAt)
      .where(sql`${t.outcome} IS NULL`),
  }),
);

/**
 * 리컨실러 재판정 상태 (스펙 docs/superpowers/specs/2026-10-08-order-reconciler-design.md §4.5).
 * 행 하나 = «규칙 × 주문». 주문이 규칙의 상황을 떠나면 러너가 지운다 — 남은 행은 «아직 그 상황에 있다»는 뜻이다.
 * rule·mode·last_result 는 varchar 다(값 목록은 order-reconcile.state.ts). tracking_row 는 #1016 행 번호 —
 * 정체 보드가 리컨실러 모듈을 import 하지 않고도 «자동 멈춤 · #12» 를 그리게 행에 둔다.
 */
export const orderReconcileState = pgTable(
  'order_reconcile_state',
  {
    rule: varchar('rule', { length: 64 }).notNull(),
    salesOrderId: uuid('sales_order_id')
      .notNull()
      .references(() => salesOrders.id, { onDelete: 'cascade' }),
    trackingRow: integer('tracking_row').notNull(),
    fingerprint: text('fingerprint').notNull(),
    mode: varchar('mode', { length: 16 }).notNull(),
    attempts: integer('attempts').notNull().default(0),
    lastResult: varchar('last_result', { length: 16 }).notNull(),
    lastError: text('last_error'),
    nextCheckAt: timestamp('next_check_at', { withTimezone: true }).notNull(),
    // NULL = 진행 중. 찍히면 정체 보드에 «자동 멈춤»으로 보인다
    gaveUpAt: timestamp('gave_up_at', { withTimezone: true }),
    firstSeenAt: timestamp('first_seen_at', { withTimezone: true }).notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull(),
  },
  (t) => ({
    pk: primaryKey({ columns: [t.rule, t.salesOrderId] }),
    idxRuleNextCheck: index('idx_order_reconcile_state_rule_next_check').on(t.rule, t.nextCheckAt),
    // 정체 보드 요약·목록이 «포기한 주문»만 찾는다
    idxGaveUp: index('idx_order_reconcile_state_gave_up')
      .on(t.salesOrderId)
      .where(sql`${t.gaveUpAt} IS NOT NULL`),
  }),
);

/** 환불을 기다리며 우리가 건 발송 보류. 사람이 풀거나 다시 건 보류와 가리려고 건 시각까지 적는다. */
export interface RefundWaitHold {
  fulfillmentOrderId: string;
  setAt: string;
}

/**
 * 결제 전액을 돌려주는 동안 출고를 멈추고, 환불이 끝나면 주문을 취소하려고 남기는 기록.
 * 환불의 끝은 Wallet 만 안다. outcome 이 비어 있으면 아직 기다리는 중이다.
 */
export const salesOrderRefundWaits = pgTable(
  'sales_order_refund_waits',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    salesOrderId: uuid('sales_order_id')
      .notNull()
      .references(() => salesOrders.id, { onDelete: 'cascade' }),
    walletIntentId: varchar('wallet_intent_id', { length: 255 }).notNull(),
    requestedBy: varchar('requested_by', { length: 255 }).notNull(),
    requestedAt: timestamp('requested_at', { withTimezone: true }).notNull().defaultNow(),
    // 실패한 뒤 다시 환불하면 이 시각만 바뀐다
    lastRequestedAt: timestamp('last_requested_at', { withTimezone: true }).notNull().defaultNow(),
    refundState: varchar('refund_state', { length: 16 })
      .$type<'pending' | 'failed' | 'not_sent' | 'unknown' | 'completed'>()
      .notNull()
      .default('unknown'),
    holds: jsonb('holds').$type<RefundWaitHold[]>().notNull().default([]),
    lastError: text('last_error'),
    // 비어 있으면 더 확인하지 않는다. 보류를 푼 기록은 늦게 나간 환불을 잡으려고 하루 더 본다
    nextCheckAt: timestamp('next_check_at', { withTimezone: true }).defaultNow(),
    outcome: varchar('outcome', { length: 16 }).$type<'cancelled' | 'shipped' | 'released' | 'not_sent'>(),
    closedAt: timestamp('closed_at', { withTimezone: true }),
  },
  (t) => ({
    uqOpenPerOrder: uniqueIndex('uq_sales_order_refund_waits_open')
      .on(t.salesOrderId)
      .where(sql`${t.outcome} IS NULL`),
    idxDue: index('idx_sales_order_refund_waits_due')
      .on(t.nextCheckAt)
      .where(sql`${t.nextCheckAt} IS NOT NULL`),
    idxIntent: index('idx_sales_order_refund_waits_intent').on(t.walletIntentId, t.requestedAt),
    ckOutcome: check(
      'ck_sales_order_refund_waits_outcome',
      sql`${t.outcome} IS NULL OR ${t.outcome} IN ('cancelled', 'shipped', 'released', 'not_sent')`,
    ),
    ckClosed: check('ck_sales_order_refund_waits_closed', sql`(${t.outcome} IS NULL) = (${t.closedAt} IS NULL)`),
  }),
);

/*───────────────────────────
 * RESERVATIONS
 *──────────────────────────*/
export const stockReservations = pgTable(
  'stock_reservations',
  {
    id: uuid('id').primaryKey().defaultRandom(),

    // 통합 예약 대상 정보
    targetType: varchar('target_type', { length: 50 }).notNull(), // 상자 줄('SHIPMENT_LINE')만 사용
    targetId: uuid('target_id').notNull(), // 상자 줄 ID

    // Task 25 contract: legacy FO-target 예약 제거 후 shipment-line 예약만 남아 NOT NULL 강제.
    shipmentLineId: uuid('shipment_line_id')
      .references(() => shipmentLines.id, { onDelete: 'restrict' })
      .notNull(),

    // 예약 기본 정보
    skuId: uuid('sku_id')
      .references(() => skus.id, { onDelete: 'restrict' })
      .notNull(),
    warehouseId: uuid('warehouse_id')
      .references(() => warehouses.id, { onDelete: 'restrict' })
      .notNull(),
    quantity: integer('quantity').notNull(),
    // 기본값이 없다 — 예약은 언제나 confirmed 로 만들고 released 로 끝난다.
    status: reservationStatusEnum('status').$type<'confirmed' | 'released'>().notNull(),

    // 예약 메타 정보
    reason: text('reason'), // 예약 사유
    stateReason: varchar('state_reason', { length: 128 }),
    invalidatedAt: timestamp('invalidated_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    // 인덱스 추가
    targetIdx: index('stock_reservations_target_idx').on(t.targetType, t.targetId),
    skuWarehouseIdx: index('stock_reservations_sku_warehouse_idx').on(t.skuId, t.warehouseId),
    statusIdx: index('stock_reservations_status_idx').on(t.status),
    // 재고 배정 입력 읽기의 «그 키의 확정 예약 합»과 떠돌이 문장이 (SKU, 창고) 로 확정 예약만 읽는다. 위 색인은 released 가 대부분이라
    // 크고(측정 L4: 예약 20만 중 확정 1.2만), 계획기가 status 색인으로 DB 의 확정 예약 전부를 읽은 뒤 키로 거르는 쪽을 골랐다.
    // 키 하나의 수요 줄 예약 합(demand_reserved)은 이 색인이 아니라 줄 색인/상태 색인 쪽이다.
    confirmedSkuWarehouseIdx: index('idx_stock_reservations_confirmed_sku_warehouse')
      .on(t.skuId, t.warehouseId)
      .where(sql`${t.status} = 'confirmed'`),
    shipmentLineIdx: index('idx_stock_reservations_shipment_line').on(t.shipmentLineId),
    ckReservationQuantityPositive: check('ck_stock_reservations_quantity_positive', sql`${t.quantity} > 0`),
    ckReservationInvalidation: check(
      'ck_stock_reservations_invalidation',
      sql`${t.invalidatedAt} IS NULL OR ${t.stateReason} IS NOT NULL`,
    ),
    ckReservationStatusLive: check('ck_stock_reservations_status_live', sql`${t.status} IN ('confirmed', 'released')`),
  }),
);

/**
 * 입점사에 넘긴 묶음(K3, 스펙 §4.1·§4.3-3). 운영자가 입점사 하나의 엑셀을 내려받으면 그 파일에 담긴 상자들이 한 묶음이 된다.
 * «넘김»은 상자 상태가 아니라 이 기록이다 — 넘긴 시각은 created_at. 다시 받기는 같은 묶음을 다시 내려받는 것이라 행이 늘지 않는다.
 * (id, supplier_id) unique 는 shipments 의 복합 FK 대상이다 — 다른 입점사의 묶음에 상자가 들어가는 것을 DB 가 막는다.
 */
export const supplierHandoffs = pgTable(
  'supplier_handoffs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    supplierId: uuid('supplier_id')
      .references(() => suppliers.id, { onDelete: 'restrict' })
      .notNull(),
    createdBy: varchar('created_by', { length: 255 }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    uqIdSupplier: unique('uq_supplier_handoffs_id_supplier').on(t.id, t.supplierId),
    idxSupplier: index('idx_supplier_handoffs_supplier').on(t.supplierId, t.createdAt),
  }),
);

/*───────────────────────────
 * SHIPMENTS
 *──────────────────────────*/
export const shipments = pgTable(
  'shipments',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    // 박스 = 송장 한 장. V2 shipment 은 planning 단계에서 'draft' 로 생성 (V1 lazy open-box·'open' 상태 은퇴, Task 25).
    // 주인은 창고(warehouse_id) 또는 입점사(supplier_id) 정확히 하나(ck_shipments_owner, K3). 창고 흐름은 warehouseIdOf 로만 좁힌다.
    warehouseId: uuid('warehouse_id').references(() => warehouses.id, { onDelete: 'restrict' }),
    supplierId: uuid('supplier_id').references(() => suppliers.id, { onDelete: 'restrict' }),
    // 입점사에 넘긴 묶음. 입점사 상자만 갖는다(ck_shipments_handoff_supplier, fk_shipments_supplier_handoff).
    supplierHandoffId: uuid('supplier_handoff_id'),
    // 자동완료 판정 기준 FO. FO↔상자 M:N 허용(B 에서 shipments unique drop). nullable: 합배송에서 미설정.
    openedForFulfillmentOrderId: uuid('opened_for_fulfillment_order_id').references(() => fulfillmentOrders.id, {
      onDelete: 'set null',
    }),
    status: shipmentStatusEnum('status').notNull().default('draft'),
    // TODO(outbound-v2-contract Task 25): require profile/recipient for planned V2 shipments.
    shippingProfileId: uuid('shipping_profile_id').references(() => deliveryProfiles.id, { onDelete: 'restrict' }),
    recipientSnapshot: jsonb('recipient_snapshot'),
    // 송장 조립 시점에만 읽어 message 에 합성한다. recipient_snapshot 에 넣지 않는 이유는
    // 합배송 그룹핑 키(canonicalConsolidationRecipient)를 크리덴셜로 오염시키지 않기 위해서다.
    entrancePassword: text('entrance_password'),
    manifestVersion: integer('manifest_version').notNull().default(1),
    reservationVersion: integer('reservation_version').notNull().default(1),
    openedBy: uuid('opened_by'),
    openedAt: timestamp('opened_at', { withTimezone: true }).notNull().defaultNow(),
    plannedAt: timestamp('planned_at', { withTimezone: true }),
    shippedAt: timestamp('shipped_at', { withTimezone: true }),
    deliveredAt: timestamp('delivered_at', { withTimezone: true }),
    supersededAt: timestamp('superseded_at', { withTimezone: true }),
    recoveryCode: varchar('recovery_code', { length: 128 }),
    lastUpdated: timestamp('last_updated', { withTimezone: true }).notNull().defaultNow(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    // 전수(취소 포함) FO 조회용.
    idxOpenedForFo: index('idx_shipments_opened_for_fo').on(t.openedForFulfillmentOrderId),
    idxShippingProfile: index('idx_shipments_shipping_profile').on(t.shippingProfileId),
    idxWarehouseStatus: index('idx_shipments_warehouse_status').on(t.warehouseId, t.status),
    ckManifestVersionPositive: check('ck_shipments_manifest_version_positive', sql`${t.manifestVersion} > 0`),
    ckReservationVersionPositive: check('ck_shipments_reservation_version_positive', sql`${t.reservationVersion} > 0`),
    ckShipmentRecoveryCode: check(
      'ck_shipments_recovery_code',
      sql`${t.status}::text <> 'recovery_required' OR ${t.recoveryCode} IS NOT NULL`,
    ),
    ckShipmentSupersededAt: check(
      'ck_shipments_superseded_at',
      sql`${t.status}::text <> 'superseded' OR ${t.supersededAt} IS NOT NULL`,
    ),
    ckShipmentOwner: check('ck_shipments_owner', sql`(${t.warehouseId} IS NULL) <> (${t.supplierId} IS NULL)`),
    ckShipmentHandoffSupplier: check(
      'ck_shipments_handoff_supplier',
      sql`${t.supplierHandoffId} IS NULL OR ${t.supplierId} IS NOT NULL`,
    ),
    fkShipmentSupplierHandoff: foreignKey({
      columns: [t.supplierHandoffId, t.supplierId],
      foreignColumns: [supplierHandoffs.id, supplierHandoffs.supplierId],
      name: 'fk_shipments_supplier_handoff',
    }).onDelete('restrict'),
    idxSupplierStatus: index('idx_shipments_supplier_status')
      .on(t.supplierId, t.status)
      .where(sql`${t.supplierId} IS NOT NULL`),
  }),
);

/**
 * 상자 라인(shipment_line) — 한 상자에 담긴 출고 라인 (Phase 1, additive).
 * source 출고주문 라인(FOI)을 참조한다. 현재는 FO 1:1 이라 상자당 그 FO 의 FOI 를 미러하지만,
 * 모델 자체는 FO↔상자 M:N(송장분할·합배송)을 표현할 수 있다(흐름 구현은 후속).
 * `consumeShipment(shipmentId)` 가 라인별로 FIFO 차감 + 예약 소진의 단위로 쓴다.
 */
export const shipmentLines = pgTable(
  'shipment_lines',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    shipmentId: uuid('shipment_id')
      .references(() => shipments.id, { onDelete: 'cascade' })
      .notNull(),
    fulfillmentOrderItemId: uuid('fulfillment_order_item_id')
      .references(() => fulfillmentOrderItems.id, { onDelete: 'restrict' })
      .notNull(),
    // 원장 차감용 denormalize (FOI 의 skuId 와 동일). 라인만으로 SHIP 이벤트를 만들 수 있게.
    skuId: uuid('sku_id')
      .references(() => skus.id, { onDelete: 'restrict' })
      .notNull(),
    qty: integer('qty').notNull(),
    reservedQty: integer('reserved_qty').notNull().default(0),
    // 같은 (창고, SKU) 안에서 이 줄을 채우는 순서 — 같은 순위 안의 타이브레이크. 0 이면 기본(접수 순)
    fillOrder: integer('fill_order').notNull().default(0),
    inspectedQty: integer('inspected_qty').notNull().default(0),
    lineVersion: integer('line_version').notNull().default(1),
    createdFromLineId: uuid('created_from_line_id').references((): AnyPgColumn => shipmentLines.id, {
      onDelete: 'set null',
    }),
    forced: boolean('forced').notNull().default(false),
    // 입점사가 «못 보냄»으로 돌려준 줄(K3, 스펙 §4.1). 취소가 아니라 사실 기록이라 수량은 그대로다. 셋은 함께 있거나 함께 없다.
    unfulfillableReason: text('unfulfillable_reason'),
    unfulfillableReportedAt: timestamp('unfulfillable_reported_at', { withTimezone: true }),
    unfulfillableReportedBy: varchar('unfulfillable_reported_by', { length: 255 }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    idxShipment: index('idx_shipment_lines_shipment').on(t.shipmentId),
    // FOI → 상자 라인 역방향 — 라인 수량 커널의 배송완료 소포 서브쿼리가 FOI 로 상자 라인을 찾는다 (K6 PR3a, R13).
    // uq_shipment_lines_shipment_foi 는 shipment_id 가 선두라 이 조회에 못 쓴다.
    idxFulfillmentOrderItem: index('idx_shipment_lines_fulfillment_order_item').on(t.fulfillmentOrderItemId),
    // SKU → 상자 라인 — 재고 배정 입력 읽기가 (창고, SKU) 키로 수요 줄을 찾는다(원장 이벤트마다). 없으면 그 창고의 draft 상자를
    // 전부 훑은 뒤 SKU 로 거른다(측정 L6: 키 하나에 15ms)
    idxSku: index('idx_shipment_lines_sku').on(t.skuId),
    // 상자당 FOI 1행 — 멱등 ensure(onConflictDoNothing)의 근거. M:N end-state 에서도 성립.
    uqShipmentFoi: unique('uq_shipment_lines_shipment_foi').on(t.shipmentId, t.fulfillmentOrderItemId),
    ckQtyPositive: check('ck_shipment_lines_qty_positive', sql`${t.qty} > 0`),
    ckInspectedRange: check(
      'ck_shipment_lines_inspected_range',
      sql`${t.inspectedQty} >= 0 AND ${t.inspectedQty} <= ${t.qty}`,
    ),
    ckReservedRange: check(
      'ck_shipment_lines_reserved_range',
      sql`${t.reservedQty} >= 0 AND ${t.reservedQty} <= ${t.qty}`,
    ),
    ckLineVersionPositive: check('ck_shipment_lines_line_version_positive', sql`${t.lineVersion} > 0`),
    idxCreatedFromLine: index('idx_shipment_lines_created_from_line').on(t.createdFromLineId),
    ckUnfulfillable: check(
      'ck_shipment_lines_unfulfillable',
      sql`(${t.unfulfillableReason} IS NULL AND ${t.unfulfillableReportedAt} IS NULL AND ${t.unfulfillableReportedBy} IS NULL)
        OR (${t.unfulfillableReportedAt} IS NOT NULL AND ${t.unfulfillableReportedBy} IS NOT NULL
          AND ${t.unfulfillableReason} IS NOT NULL AND length(btrim(${t.unfulfillableReason})) > 0)`,
    ),
  }),
);

/**
 * 리컨실러 상자 규칙의 재판정 상태(스펙 2026-10-08 §11.2 D17). 행 하나 = «규칙 × 상자». 칸의 뜻은 order_reconcile_state 와 같다.
 * (rule, next_check_at) 인덱스는 두지 않는다 — 상자 후보는 판정 결과에서 고른 id 로 PK 를 찾는다.
 */
export const shipmentReconcileState = pgTable(
  'shipment_reconcile_state',
  {
    rule: varchar('rule', { length: 64 }).notNull(),
    shipmentId: uuid('shipment_id')
      .notNull()
      .references(() => shipments.id, { onDelete: 'cascade' }),
    trackingRow: integer('tracking_row').notNull(),
    fingerprint: text('fingerprint').notNull(),
    mode: varchar('mode', { length: 16 }).notNull(),
    attempts: integer('attempts').notNull().default(0),
    lastResult: varchar('last_result', { length: 16 }).notNull(),
    lastError: text('last_error'),
    nextCheckAt: timestamp('next_check_at', { withTimezone: true }).notNull(),
    // NULL = 진행 중. 찍히면 그 상자에 라인이 있는 주문마다 정체 보드에 «자동 멈춤»으로 보인다(D18)
    gaveUpAt: timestamp('gave_up_at', { withTimezone: true }),
    firstSeenAt: timestamp('first_seen_at', { withTimezone: true }).notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull(),
  },
  (t) => ({
    pk: primaryKey({ columns: [t.rule, t.shipmentId] }),
    // 정체 보드 요약·목록이 «포기한 상자»만 찾는다
    idxGaveUp: index('idx_shipment_reconcile_state_gave_up')
      .on(t.shipmentId)
      .where(sql`${t.gaveUpAt} IS NOT NULL`),
  }),
);

export const shipmentTracking = pgTable(
  'shipment_tracking',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    shipmentId: uuid('shipment_id')
      .references(() => shipments.id, { onDelete: 'cascade' })
      .notNull(),
    // Task 25 contract: V2 tracking 행은 항상 dispatch attempt 에 연결 (shipment-delivery-tracking.service:163).
    dispatchAttemptId: uuid('dispatch_attempt_id')
      .references(() => dispatchAttempts.id, { onDelete: 'restrict' })
      .notNull(),
    providerEventId: varchar('provider_event_id', { length: 255 }),
    status: shipmentStatusEnum('status').notNull(),
    location: varchar('location', { length: 255 }),
    timestamp: timestamp('timestamp', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    idxTrackingAttempt: index('idx_shipment_tracking_attempt').on(t.dispatchAttemptId),
    uqProviderEvent: uniqueIndex('uq_shipment_tracking_provider_event')
      .on(t.dispatchAttemptId, t.providerEventId)
      .where(sql`${t.providerEventId} IS NOT NULL`),
  }),
);

/** 공급처 배송 확인의 사람·근거 기록. 추적 행과 같은 트랜잭션에서 한 시도당 한 번만 쓴다. */
export const supplierDeliveryConfirmations = pgTable(
  'supplier_delivery_confirmations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    shipmentId: uuid('shipment_id')
      .references(() => shipments.id, { onDelete: 'restrict' })
      .notNull(),
    dispatchAttemptId: uuid('dispatch_attempt_id')
      .references(() => dispatchAttempts.id, { onDelete: 'restrict' })
      .notNull(),
    actorId: uuid('actor_id').notNull(),
    evidence: text('evidence').notNull(),
    confirmedAt: timestamp('confirmed_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    uqAttempt: uniqueIndex('uq_supplier_delivery_confirmations_attempt').on(t.dispatchAttemptId),
  }),
);

/*───────────────────────────
 * SALES VARIANT POLICIES
 *──────────────────────────*/
export const salesVariantPolicies = pgTable('sales_variant_policies', {
  variantId: uuid('variant_id').primaryKey(),
  inventoryManagement: boolean('inventory_management').notNull().default(false),
  preStockSellable: boolean('pre_stock_sellable').notNull().default(false),
  alwaysSellableZeroStock: boolean('always_sellable_zero_stock').notNull().default(false),
  availabilityOverride: varchar('availability_override', {
    length: 32,
  }).$type<'manual_out_of_stock' | 'coming_soon' | null>(),
  // 출시예정 안내에 띄울 날짜. 판매 개시를 트리거하지 않는 **표시 전용** 값이다
  // (판매를 여는 건 입고 — ADR-0028). 비우면 스토어프론트가 "곧 출시 예정"만 띄운다.
  comingSoonDate: date('coming_soon_date'),
  restockDate: date('restock_date'),
  restockApproximate: boolean('restock_approximate').notNull().default(false),
  // 표시 전용 단종 예정. 판매·발주 동작은 바꾸지 않는다.
  discontinuing: boolean('discontinuing').notNull().default(false),
  effectiveFrom: timestamp('effective_from', { withTimezone: true }),
  effectiveTo: timestamp('effective_to', { withTimezone: true }),
  updatedBy: uuid('updated_by'),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

/*───────────────────────────
 * SETTINGS & HOLIDAYS
 *──────────────────────────*/
export const settings = pgTable('settings', {
  id: uuid('id').primaryKey().defaultRandom(),
  warehouseId: uuid('warehouse_id')
    .references(() => warehouses.id, { onDelete: 'cascade' })
    .notNull(),
  key: settingKeyEnum('key').notNull(),
  value: text('value').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const holidays = pgTable('holidays', {
  id: uuid('id').primaryKey().defaultRandom(),
  date: timestamp('date', { mode: 'date' }).notNull(),
  name: varchar('name', { length: 128 }).notNull(),
  isCustom: boolean('is_custom').notNull().default(false),
  source: varchar('source', { length: 255 }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

/*───────────────────────────
 * REPLENISHMENT — 통계 층 (#743 A, 스펙 §4 · §6 · §8.1)
 * 실수는 double precision, 금액은 bigint, 달력일은 date(mode:'string').
 *──────────────────────────*/

/** 전역 설정 1행(key='default'). A 는 읽기만, PUT 은 B(스펙 §8.1). 시드가 채운다 — 비어 있으면 db:seed:ref 미실행. */
export const replenishmentSettings = pgTable('replenishment_settings', {
  key: varchar('key', { length: 32 }).primaryKey(),
  adiThreshold: doublePrecision('adi_threshold').notNull().default(1.32),
  cv2Threshold: doublePrecision('cv2_threshold').notNull().default(0.49),
  classificationWindowDays: integer('classification_window_days').notNull().default(365),
  paramWindowDaysFrequent: integer('param_window_days_frequent').notNull().default(90),
  paramWindowDaysSparse: integer('param_window_days_sparse').notNull().default(365),
  minDemandEvents: integer('min_demand_events').notNull().default(3),
  minLeadTimeObservations: integer('min_lead_time_observations').notNull().default(5),
  leadTimeWindowDays: integer('lead_time_window_days').notNull().default(365),
  gradeACut: doublePrecision('grade_a_cut').notNull().default(0.8),
  gradeBCut: doublePrecision('grade_b_cut').notNull().default(0.95),
  /** D0 — 셀메이트 시드는 이 날 이전만, core 는 이 날 이후만(스펙 §4.1). 시드 스크립트가 설정한다. */
  demandCoreSince: date('demand_core_since', { mode: 'string' }),
  demandRecomputeDays: integer('demand_recompute_days').notNull().default(14),
  consolidationBufferDays: integer('consolidation_buffer_days').notNull().default(7),
  defaultLeadTimeDays: doublePrecision('default_lead_time_days').notNull().default(30),
  defaultLeadTimeStdDays: doublePrecision('default_lead_time_std_days'),
  defaultTransferLeadTimeDays: doublePrecision('default_transfer_lead_time_days').notNull().default(14),
  defaultTransferLeadTimeStdDays: doublePrecision('default_transfer_lead_time_std_days'),
  defaultLeadTimeCv: doublePrecision('default_lead_time_cv').notNull().default(0.25),
  defaultCoverDays: integer('default_cover_days').notNull().default(30),
  defaultTransferCoverDays: integer('default_transfer_cover_days').notNull().default(14),
  updatedBy: uuid('updated_by'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

/** SKU × KST 달력일 수요. qty ≥ 0. amount(원)는 등급 산정용, null 허용. */
export const skuDemandDaily = pgTable(
  'sku_demand_daily',
  {
    skuId: uuid('sku_id')
      .references(() => skus.id, { onDelete: 'cascade' })
      .notNull(),
    demandDate: date('demand_date', { mode: 'string' }).notNull(),
    qty: integer('qty').notNull(),
    amount: bigint('amount', { mode: 'number' }),
    source: demandSourceEnum('source').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    pk: primaryKey(t.skuId, t.demandDate),
    idxSkuDemandDailyDate: index('idx_sku_demand_daily_date').on(t.demandDate),
    chkQty: check('chk_sku_demand_daily_qty', sql`${t.qty} >= 0`),
  }),
);

/** SKU 당 1행. 통계 사실만 — 안전재고 · 재주문점은 저장하지 않는다(D5). */
export const skuDemandProfiles = pgTable(
  'sku_demand_profiles',
  {
    skuId: uuid('sku_id')
      .primaryKey()
      .references(() => skus.id, { onDelete: 'cascade' }),
    pattern: demandPatternEnum('pattern').notNull(),
    grade: demandGradeEnum('grade').notNull(),
    adi: doublePrecision('adi'),
    cv2: doublePrecision('cv2'),
    dailyMean: doublePrecision('daily_mean').notNull().default(0),
    dailyStd: doublePrecision('daily_std').notNull().default(0),
    /** 항상 param_window_days_frequent 창의 일평균 — 레거시 재주문점(μ_D(90)·μ_L) 전용 */
    dailyMean90: doublePrecision('daily_mean_90').notNull().default(0),
    sizeMean: doublePrecision('size_mean'),
    sizeStd: doublePrecision('size_std'),
    intervalMean: doublePrecision('interval_mean'),
    historyDays: integer('history_days').notNull().default(0),
    demandEvents: integer('demand_events').notNull().default(0),
    classificationFrom: date('classification_from', { mode: 'string' }).notNull(),
    classificationTo: date('classification_to', { mode: 'string' }).notNull(),
    paramFrom: date('param_from', { mode: 'string' }).notNull(),
    paramTo: date('param_to', { mode: 'string' }).notNull(),
    computedAt: timestamp('computed_at', { withTimezone: true }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    idxSkuDemandProfilesPattern: index('idx_sku_demand_profiles_pattern').on(t.pattern),
  }),
);

/** L1 관측: 발주 라인 ordered_at → 첫 입고(스펙 §4.4). n < 2 면 std null. */
export const supplierLeadTimeProfiles = pgTable('supplier_lead_time_profiles', {
  supplierId: uuid('supplier_id')
    .primaryKey()
    .references(() => suppliers.id, { onDelete: 'cascade' }),
  observations: integer('observations').notNull(),
  meanDays: doublePrecision('mean_days').notNull(),
  stdDays: doublePrecision('std_days'),
  windowFrom: date('window_from', { mode: 'string' }).notNull(),
  windowTo: date('window_to', { mode: 'string' }).notNull(),
  computedAt: timestamp('computed_at', { withTimezone: true }).notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

/** L2 관측: 지시서 shipped_at → 첫 수령. (from, to) 창고 쌍 당 1행. */
export const routeLeadTimeProfiles = pgTable(
  'route_lead_time_profiles',
  {
    fromWarehouseId: uuid('from_warehouse_id')
      .references(() => warehouses.id, { onDelete: 'cascade' })
      .notNull(),
    toWarehouseId: uuid('to_warehouse_id')
      .references(() => warehouses.id, { onDelete: 'cascade' })
      .notNull(),
    observations: integer('observations').notNull(),
    meanDays: doublePrecision('mean_days').notNull(),
    stdDays: doublePrecision('std_days'),
    windowFrom: date('window_from', { mode: 'string' }).notNull(),
    windowTo: date('window_to', { mode: 'string' }).notNull(),
    computedAt: timestamp('computed_at', { withTimezone: true }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    pk: primaryKey(t.fromWarehouseId, t.toWarehouseId),
  }),
);

/*───────────────────────────
 * REPLENISHMENT — 규칙 층 (#743 B, 스펙 §6). 사람이 소유하는 입력. 마스터 표에 컬럼을 얹지 않는다(D6).
 *──────────────────────────*/

/** 등급별 목표 예측 실패율 α. 3행(A · B · C)은 시드가 채운다 — 등급은 모든 SKU 에 있어 α 가 빠지지 않는다. */
export const replenishmentGradeRules = pgTable('replenishment_grade_rules', {
  grade: demandGradeEnum('grade').primaryKey(),
  alpha: doublePrecision('alpha').notNull(),
  updatedBy: uuid('updated_by'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

/** 공급사 L1 규칙. 관측(n ≥ min_lead_time_observations) 이 있으면 관측이 이긴다(§6 우선순위). */
export const replenishmentSupplierRules = pgTable('replenishment_supplier_rules', {
  supplierId: uuid('supplier_id')
    .primaryKey()
    .references(() => suppliers.id, { onDelete: 'restrict' }),
  leadTimeDays: doublePrecision('lead_time_days').notNull(),
  leadTimeStdDays: doublePrecision('lead_time_std_days'),
  coverDays: integer('cover_days').notNull(),
  updatedBy: uuid('updated_by'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

/** 창고 쌍 L2 규칙. */
export const replenishmentRouteRules = pgTable(
  'replenishment_route_rules',
  {
    fromWarehouseId: uuid('from_warehouse_id')
      .references(() => warehouses.id, { onDelete: 'restrict' })
      .notNull(),
    toWarehouseId: uuid('to_warehouse_id')
      .references(() => warehouses.id, { onDelete: 'restrict' })
      .notNull(),
    leadTimeDays: doublePrecision('lead_time_days').notNull(),
    leadTimeStdDays: doublePrecision('lead_time_std_days'),
    coverDays: integer('cover_days').notNull(),
    updatedBy: uuid('updated_by'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    pk: primaryKey(t.fromWarehouseId, t.toWarehouseId),
    ckDistinct: check('ck_replenishment_route_rules_distinct', sql`${t.fromWarehouseId} <> ${t.toWarehouseId}`),
  }),
);

/** SKU 예외. excluded 는 제안에서 빠진다(excluded_until 이 오늘보다 앞이면 auto). safety_stock 은 계산을 대체. */
export const replenishmentSkuOverrides = pgTable(
  'replenishment_sku_overrides',
  {
    skuId: uuid('sku_id')
      .primaryKey()
      .references(() => skus.id, { onDelete: 'cascade' }),
    mode: replenishmentOverrideModeEnum('mode').notNull().default('auto'),
    excludedUntil: date('excluded_until', { mode: 'string' }),
    safetyStock: integer('safety_stock'),
    alpha: doublePrecision('alpha'),
    memo: varchar('memo', { length: 255 }),
    updatedBy: uuid('updated_by'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    idxReplenishmentSkuOverridesMode: index('idx_replenishment_sku_overrides_mode').on(t.mode),
    ckAlpha: check(
      'ck_replenishment_sku_overrides_alpha',
      sql`${t.alpha} IS NULL OR (${t.alpha} > 0 AND ${t.alpha} < 1)`,
    ),
    ckSafetyStock: check(
      'ck_replenishment_sku_overrides_safety_stock',
      sql`${t.safetyStock} IS NULL OR ${t.safetyStock} >= 0`,
    ),
  }),
);

/*───────────────────────────
 * PURCHASE ORDERS
 *──────────────────────────*/
export const purchaseOrders = pgTable('purchase_orders', {
  id: uuid('id').primaryKey().defaultRandom(),
  type: poTypeEnum('type').notNull(),
  supplierId: uuid('supplier_id').references(() => suppliers.id), // 공급사 참조 추가
  // 도착예정일은 헤더가 아니라 라인이 갖는다(#724 항목 9). 라인마다 실제 발주 시점이
  // 다르므로 ETA 도 라인마다 다르다. 응답의 expectedArrival 은 MIN(라인 ETA) 파생이다.
  status: poStatusEnum('status').notNull().default('created'),

  // 최종 목적지 창고 추적을 위한 새 필드들
  sourceWarehouseId: uuid('source_warehouse_id')
    .references(() => warehouses.id, { onDelete: 'restrict' })
    .notNull(), // 직접 입고될 창고 (중국/부천)
  destinationWarehouseId: uuid('destination_warehouse_id')
    .references(() => warehouses.id, { onDelete: 'restrict' })
    .notNull(), // 최종 목적지 창고 (보통 부천)
  requiresTransfer: boolean('requires_transfer').notNull().default(false), // 창고간 이동 필요 여부

  // Audit workflow fields
  auditStatus: poAuditStatusEnum('audit_status').notNull().default('draft'),
  submittedForAuditAt: timestamp('submitted_for_audit_at', { withTimezone: true }),
  submittedForAuditBy: uuid('submitted_for_audit_by'),
  auditedAt: timestamp('audited_at', { withTimezone: true }),
  auditedBy: uuid('audited_by'),
  auditNotes: text('audit_notes'),

  /** 발주 취소 기록. status='cancelled' 인 행에서만 채워진다. */
  cancelledReason: text('cancelled_reason'),
  cancelledAt: timestamp('cancelled_at', { withTimezone: true }),
  cancelledBy: uuid('cancelled_by'),

  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const purchaseOrderLines = pgTable(
  'purchase_order_lines',
  {
    poId: uuid('po_id')
      .references(() => purchaseOrders.id, { onDelete: 'cascade' })
      .notNull(),
    skuId: uuid('sku_id')
      .references(() => skus.id, { onDelete: 'restrict' })
      .notNull(),
    /** 요청 수량. 실행이 덮어쓰지 않는다 — 실행 결과는 orderedQty 로 간다. */
    quantity: integer('quantity').notNull(),
    unitPrice: integer('unit_price'), // 실제 발주 시점에 확정된다
    status: poLineStatusEnum('status').notNull().default('requested'),
    /** 실발주 수량. status='ordered' 일 때만 채워진다. 0 은 허용하지 않는다(=unavailable). */
    orderedQty: integer('ordered_qty'),
    /**
     * 라인별 도착예정일. `timestamp` 가 아니라 `date` + mode:'string' 인 것이 중요하다 —
     * 앱 경계에 Date 객체를 두면 drizzle 의 toISOString 직렬화·IsDateString 의 오프셋
     * 통과·raw sql 의 Date 바인딩이 전부 하루를 밀거나 드라이버를 터뜨린다.
     */
    expectedArrival: date('expected_arrival', { mode: 'string' }),
    orderedAt: timestamp('ordered_at', { withTimezone: true }),
    orderedBy: uuid('ordered_by'),
    unavailableReason: text('unavailable_reason'),
    /**
     * 받은 누계. **발주 행 잠금 안에서만** 갱신한다(스펙 §4.1·§7.1). 정본은 링크된 회차 라인의
     * `quantity − canceled_qty` 합이고 이 컬럼은 그 캐시다 — 파리티는 통합 스펙이 고정한다.
     */
    receivedQty: integer('received_qty').notNull().default(0),
    /** 잔량 포기 사유. `closedAt` 이 null 이 아니면 잔량 포기된 라인이다. */
    closedReason: text('closed_reason'),
    closedAt: timestamp('closed_at', { withTimezone: true }),
    closedBy: uuid('closed_by'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    pk: primaryKey(t.poId, t.skuId),
    idxRestockArrival: index('idx_po_lines_restock_arrival')
      .on(t.skuId, t.expectedArrival)
      .where(
        sql`${t.status} = 'ordered' AND ${t.closedAt} IS NULL AND ${t.receivedQty} < COALESCE(${t.orderedQty}, 0) AND ${t.expectedArrival} IS NOT NULL`,
      ),
    // 실발주 전에는 받을 수 없고, 실발주를 넘겨 받을 수 없다(D7). CHECK 는 NULL 을 통과시키므로 COALESCE.
    ckReceived: check(
      'ck_po_lines_received',
      sql`${t.receivedQty} >= 0 AND ${t.receivedQty} <= COALESCE(${t.orderedQty}, 0)`,
    ),
    // 잔량 포기는 실발주된 라인에만 있다.
    ckClosed: check('ck_po_lines_closed', sql`${t.closedAt} IS NULL OR ${t.status} = 'ordered'`),
    // 실발주 수량은 실발주된 라인에만, 그리고 반드시 있다 — 지금까지 주석뿐이던 규칙.
    ckOrderedQty: check('ck_po_lines_ordered_qty', sql`(${t.status} = 'ordered') = (${t.orderedQty} IS NOT NULL)`),
  }),
);

/**
 * 발주 라인 ↔ 커널 회차 라인 링크(조달 소유, 스펙 §4.2). 수량은 복사하지 않는다 — 회차 라인의
 * `quantity`·`canceled_qty` 가 진실이다. 취소된 회차의 링크 행도 이력으로 남는다.
 * FK 방향은 문서 → 커널이다. `ON DELETE RESTRICT`: 발주·회차 삭제 경로가 없다.
 */
export const purchaseOrderReceiptLines = pgTable(
  'purchase_order_receipt_lines',
  {
    poId: uuid('po_id').notNull(),
    skuId: uuid('sku_id').notNull(),
    receiptLineId: uuid('receipt_line_id')
      .primaryKey()
      .references(() => inboundReceiptLines.id, { onDelete: 'restrict' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    fkLine: foreignKey({
      columns: [t.poId, t.skuId],
      foreignColumns: [purchaseOrderLines.poId, purchaseOrderLines.skuId],
      name: 'fk_po_receipt_lines_line',
    }).onDelete('restrict'),
    ixLine: index('ix_po_receipt_lines_line').on(t.poId, t.skuId),
  }),
);

export const purchaseOrderInspections = pgTable(
  'purchase_order_inspections',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    poId: uuid('po_id')
      .notNull()
      .references(() => purchaseOrders.id, { onDelete: 'restrict' }),
    warehouseId: uuid('warehouse_id')
      .notNull()
      .references(() => warehouses.id, { onDelete: 'restrict' }),
    inspectedBy: uuid('inspected_by'),
    inspectedAt: timestamp('inspected_at', { withTimezone: true }).notNull().defaultNow(),
    receiptId: uuid('receipt_id').references(() => inboundReceipts.id, { onDelete: 'set null' }),
    extraReceiptId: uuid('extra_receipt_id').references(() => inboundReceipts.id, { onDelete: 'set null' }),
    supplierNotifiedAt: timestamp('supplier_notified_at', { withTimezone: true }),
    supplierNotifiedBy: uuid('supplier_notified_by'),
  },
  (t) => ({
    ixPo: index('ix_po_inspections_po').on(t.poId, t.inspectedAt),
  }),
);

export const purchaseOrderInspectionDiscrepancies = pgTable(
  'purchase_order_inspection_discrepancies',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    inspectionId: uuid('inspection_id')
      .notNull()
      .references(() => purchaseOrderInspections.id, { onDelete: 'cascade' }),
    skuId: uuid('sku_id')
      .notNull()
      .references(() => skus.id, { onDelete: 'restrict' }),
    kind: purchaseOrderDiscrepancyKindEnum('kind').notNull(),
    reason: purchaseOrderDiscrepancyReasonEnum('reason').notNull(),
    quantity: integer('quantity').notNull(),
  },
  (t) => ({
    uqSku: unique('uq_po_inspection_discrepancies_sku').on(t.inspectionId, t.skuId),
    ckQty: check('ck_po_inspection_discrepancies_qty', sql`${t.quantity} > 0`),
    ckReason: check(
      'ck_po_inspection_discrepancies_reason',
      sql`(${t.kind} = 'short' AND ${t.reason} IN ('not_arrived', 'later', 'damaged')) OR (${t.kind} = 'over' AND ${t.reason} IN ('extra', 'wrong_item'))`,
    ),
  }),
);

/*───────────────────────────
 * PURCHASE ORDER CART
 *──────────────────────────*/
export const purchaseOrderCart = pgTable('purchase_order_cart', {
  id: uuid('id').primaryKey().defaultRandom(),
  skuId: uuid('sku_id')
    .references(() => skus.id, { onDelete: 'restrict' })
    .notNull(),
  quantity: integer('quantity').notNull(),
  type: poTypeEnum('type').notNull(),
  supplierId: uuid('supplier_id').references(() => suppliers.id, { onDelete: 'restrict' }),
  createdBy: uuid('created_by').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

/*───────────────────────────
 * STOCKTAKING (재고 실사)
 *──────────────────────────*/
// Stocktaking sessions table
export const stocktakingSessions = pgTable('stocktaking_sessions', {
  revision: integer('revision').notNull().default(1),
  id: uuid('id').primaryKey().defaultRandom(),
  warehouseId: uuid('warehouse_id')
    .references(() => warehouses.id, { onDelete: 'restrict' })
    .notNull(),
  sessionName: varchar('session_name', { length: 255 }).notNull(),
  status: stocktakingStatusEnum('status').notNull().default('draft'),
  startedAt: timestamp('started_at', { withTimezone: true }),
  completedAt: timestamp('completed_at', { withTimezone: true }),
  startedBy: uuid('started_by'), // FK to users (if available)
  notes: text('notes'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

// Stocktaking lines table (individual count records)
export const stocktakingLines = pgTable(
  'stocktaking_lines',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    sessionId: uuid('session_id')
      .references(() => stocktakingSessions.id, { onDelete: 'cascade' })
      .notNull(),
    skuId: uuid('sku_id')
      .references(() => skus.id, { onDelete: 'restrict' })
      .notNull(),
    locationId: uuid('location_id').references(() => locations.id, { onDelete: 'restrict' }),
    expectedQuantity: integer('expected_quantity').notNull(),
    countedQuantity: integer('counted_quantity'),
    revision: integer('revision').notNull().default(1),
    countBaselineVersion: integer('count_baseline_version'),
    variance: integer('variance'), // Calculated: countedQuantity - expectedQuantity
    scannedBarcode: varchar('scanned_barcode', { length: 64 }),
    status: varchar('status', { length: 20 }).notNull().default('pending'), // pending, counted, verified
    countedAt: timestamp('counted_at', { withTimezone: true }),
    countedBy: uuid('counted_by'), // FK to users
    notes: text('notes'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    idxStocktakingLineSession: index('idx_stocktaking_line_session').on(t.sessionId),
    idxStocktakingLineSku: index('idx_stocktaking_line_sku').on(t.skuId),
    idxStocktakingLineLocation: index('idx_stocktaking_line_location').on(t.locationId),
    uqStocktakingLine: unique('uq_stocktaking_line_session_sku_location')
      .on(t.sessionId, t.skuId, t.locationId)
      .nullsNotDistinct(),
  }),
);

// Stocktaking adjustments table (generated from variances)
export const stocktakingAdjustments = pgTable(
  'stocktaking_adjustments',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    sessionId: uuid('session_id')
      .references(() => stocktakingSessions.id, { onDelete: 'restrict' })
      .notNull(),
    lineId: uuid('line_id')
      .references(() => stocktakingLines.id, { onDelete: 'restrict' })
      .notNull(),
    stockEventId: uuid('stock_event_id').references(() => stockEvents.id, { onDelete: 'restrict' }),
    adjustmentQuantity: integer('adjustment_quantity').notNull(),
    adjustmentType: varchar('adjustment_type', { length: 20 }).notNull(), // 'INCREASE' or 'DECREASE'
    reason: varchar('reason', { length: 255 }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    appliedBy: uuid('applied_by'),
  },
  (t) => ({
    idxAdjustmentSession: index('idx_adjustment_session').on(t.sessionId),
    idxAdjustmentLine: index('idx_adjustment_line').on(t.lineId),
    uqStocktakingAdjustmentLine: unique('uq_stocktaking_adjustment_line').on(t.lineId),
  }),
);

/*───────────────────────────
 * INBOUND RECEIPTS (헤더/라인)
 *──────────────────────────*/
export const inboundReceipts = pgTable(
  'inbound_receipts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    method: inboundMethodEnum('method').notNull(),
    warehouseId: uuid('warehouse_id')
      .references(() => warehouses.id, { onDelete: 'cascade' })
      .notNull(),
    locationId: uuid('location_id').references(() => locations.id, { onDelete: 'set null' }),
    occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull(),
    status: inboundReceiptStatusEnum('status').notNull().default('posted'),
    totalQuantity: integer('total_quantity').notNull().default(0),
    journalId: uuid('journal_id').references(() => stockJournals.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    idxInboundReceiptsWhTime: index('idx_inbound_receipts_wh_time').on(t.warehouseId, t.occurredAt),
  }),
);

export const inboundReceiptLines = pgTable(
  'inbound_receipt_lines',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    receiptId: uuid('receipt_id')
      .references(() => inboundReceipts.id, { onDelete: 'cascade' })
      .notNull(),
    skuId: uuid('sku_id')
      .references(() => skus.id, { onDelete: 'restrict' })
      .notNull(),
    quantity: integer('quantity').notNull(),
    originLocationId: uuid('origin_location_id').references(() => locations.id, { onDelete: 'set null' }),
    eventId: uuid('event_id').references(() => stockEvents.id, { onDelete: 'set null' }),
    memo: varchar('memo', { length: 255 }),
    // counters for domain invariants
    returnedQty: integer('returned_qty').notNull().default(0),
    canceledQty: integer('canceled_qty').notNull().default(0),
    putawayFromOriginQty: integer('putaway_from_origin_qty').notNull().default(0),
    source: inboundReceiptSourceEnum('source').notNull().default('direct'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    idxInboundLinesReceipt: index('idx_inbound_lines_receipt').on(t.receiptId),
    idxInboundLinesSku: index('idx_inbound_lines_sku').on(t.skuId),
    idxInboundLinesEvent: index('idx_inbound_lines_event').on(t.eventId),
  }),
);

/*───────────────────────────
 * INBOUND SHIPMENTS (중국 선적 입고)
 *──────────────────────────*/
export type InboundShipmentLineRaw = Record<string, unknown>;
export type InboundShipmentAiCandidate = { skuId: string; reason: string };

export const inboundShipments = pgTable(
  'inbound_shipments',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    warehouseId: uuid('warehouse_id')
      .references(() => warehouses.id, { onDelete: 'restrict' })
      .notNull(),
    status: inboundShipmentStatusEnum('status').notNull().default('draft'),
    name: varchar('name', { length: 255 }).notNull(),
    // date 문자열 — purchase_order_lines.expected_arrival 과 같은 이유(Date 객체 경계 함정)
    expectedArrival: date('expected_arrival', { mode: 'string' }),
    // 처음 약속한 도착 예정일 — 확정 때(또는 확정 뒤 처음 날짜가 생긴 때) 한 번만 채운다. 이후 expected_arrival 이 밀려도 그대로.
    promisedArrival: date('promised_arrival', { mode: 'string' }),
    sourceFileId: uuid('source_file_id'),
    sourceFileName: varchar('source_file_name', { length: 255 }),
    memo: text('memo'),
    createdBy: uuid('created_by'),
    confirmedAt: timestamp('confirmed_at', { withTimezone: true }),
    confirmedBy: uuid('confirmed_by'),
    closedAt: timestamp('closed_at', { withTimezone: true }),
    closedBy: uuid('closed_by'),
    closedReason: text('closed_reason'),
    canceledAt: timestamp('canceled_at', { withTimezone: true }),
    canceledBy: uuid('canceled_by'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    idxInboundShipmentsWhStatus: index('idx_inbound_shipments_wh_status').on(t.warehouseId, t.status),
  }),
);

export const inboundShipmentBoxes = pgTable(
  'inbound_shipment_boxes',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    shipmentId: uuid('shipment_id')
      .references(() => inboundShipments.id, { onDelete: 'cascade' })
      .notNull(),
    label: varchar('label', { length: 32 }).notNull(),
    sortKey: integer('sort_key').notNull(),
    origin: inboundShipmentBoxOriginEnum('origin').notNull(),
    disposition: inboundShipmentBoxDispositionEnum('disposition').notNull().default('stock'),
    forwardNote: text('forward_note'),
    status: inboundShipmentBoxStatusEnum('status').notNull().default('open'),
    receiptId: uuid('receipt_id').references(() => inboundReceipts.id, { onDelete: 'set null' }),
    receivedAt: timestamp('received_at', { withTimezone: true }),
    receivedBy: uuid('received_by'),
    version: integer('version').notNull().default(0),
  },
  (t) => ({
    uqInboundShipmentBoxLabel: unique('uq_inbound_shipment_boxes_label').on(t.shipmentId, t.label),
    // 전달용 상자는 확정되지 않는다
    ckInboundShipmentBoxForwardOpen: check(
      'ck_inbound_shipment_boxes_forward_open',
      sql`${t.disposition} <> 'forward' OR ${t.status} = 'open'`,
    ),
  }),
);

export const inboundShipmentLines = pgTable(
  'inbound_shipment_lines',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    shipmentId: uuid('shipment_id')
      .references(() => inboundShipments.id, { onDelete: 'cascade' })
      .notNull(),
    rowNumber: integer('row_number').notNull(),
    raw: jsonb('raw').$type<InboundShipmentLineRaw>().notNull(),
    kind: inboundShipmentLineKindEnum('kind').notNull(),
    skuId: uuid('sku_id').references(() => skus.id, { onDelete: 'restrict' }),
    expectedQty: integer('expected_qty'),
    resolution: inboundShipmentLineResolutionEnum('resolution'),
    resolvedBy: uuid('resolved_by'),
    resolvedAt: timestamp('resolved_at', { withTimezone: true }),
    issues: text('issues')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    // 참고용 — 어떤 판정 코드도 읽지 않는다
    aiCandidates: jsonb('ai_candidates').$type<InboundShipmentAiCandidate[]>(),
  },
  (t) => ({
    idxInboundShipmentLinesRow: index('idx_inbound_shipment_lines_row').on(t.shipmentId, t.rowNumber),
    idxInboundShipmentLinesSku: index('idx_inbound_shipment_lines_sku')
      .on(t.skuId)
      .where(sql`${t.kind} = 'sku'`),
    ckInboundShipmentLineSku: check(
      'ck_inbound_shipment_lines_sku',
      sql`(${t.kind} = 'sku') = (${t.skuId} IS NOT NULL)`,
    ),
    ckInboundShipmentLineQty: check(
      'ck_inbound_shipment_lines_qty',
      sql`${t.kind} = 'unresolved' OR (${t.expectedQty} IS NOT NULL AND ${t.expectedQty} > 0)`,
    ),
  }),
);

export const inboundShipmentLineBoxes = pgTable(
  'inbound_shipment_line_boxes',
  {
    lineId: uuid('line_id')
      .references(() => inboundShipmentLines.id, { onDelete: 'cascade' })
      .notNull(),
    boxId: uuid('box_id')
      .references(() => inboundShipmentBoxes.id, { onDelete: 'cascade' })
      .notNull(),
  },
  (t) => ({
    pk: primaryKey({ columns: [t.lineId, t.boxId] }),
    idxInboundShipmentLineBoxesBox: index('idx_inbound_shipment_line_boxes_box').on(t.boxId),
  }),
);

export const inboundShipmentBoxCounts = pgTable(
  'inbound_shipment_box_counts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    boxId: uuid('box_id')
      .references(() => inboundShipmentBoxes.id, { onDelete: 'restrict' })
      .notNull(),
    // null = 리스트에 없던 물건
    lineId: uuid('line_id').references(() => inboundShipmentLines.id, { onDelete: 'restrict' }),
    skuId: uuid('sku_id').references(() => skus.id, { onDelete: 'restrict' }),
    countedQty: integer('counted_qty').notNull(),
    // 'list' = 리스트대로(세지 않고 예정 수량을 받음). 리스트에 없던 물건·범위 줄은 늘 'counted'
    countMethod: inboundShipmentCountMethodEnum('count_method').notNull().default('counted'),
    receiptLineId: uuid('receipt_line_id')
      .references(() => inboundReceiptLines.id, { onDelete: 'set null' })
      .unique(),
    canceledAt: timestamp('canceled_at', { withTimezone: true }),
    canceledBy: uuid('canceled_by'),
    createdBy: uuid('created_by'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    uqInboundShipmentBoxCountLive: uniqueIndex('uq_inbound_shipment_box_counts_live')
      .on(t.boxId, t.lineId)
      .where(sql`${t.canceledAt} IS NULL AND ${t.lineId} IS NOT NULL`),
    ckInboundShipmentBoxCountQty: check('ck_inbound_shipment_box_counts_qty', sql`${t.countedQty} >= 0`),
    ckInboundShipmentBoxCountSku: check(
      'ck_inbound_shipment_box_counts_sku',
      sql`${t.lineId} IS NOT NULL OR ${t.skuId} IS NOT NULL`,
    ),
    ckInboundShipmentBoxCountMethod: check(
      'ck_inbound_shipment_box_counts_method',
      sql`${t.lineId} IS NOT NULL OR ${t.countMethod} = 'counted'`,
    ),
    ckInboundShipmentBoxCountUnplannedQty: check(
      'ck_inbound_shipment_box_counts_unplanned_qty',
      sql`${t.lineId} IS NOT NULL OR ${t.countedQty} > 0`,
    ),
  }),
);

/*───────────────────────────
 * INBOUND WORK LOGS (타임라인)
 *──────────────────────────*/
export const inboundWorkLogs = pgTable(
  'inbound_work_logs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    type: inboundWorkTypeEnum('type').notNull(),
    timestamp: timestamp('timestamp', { withTimezone: true }).notNull().defaultNow(),
    receiptId: uuid('receipt_id').references(() => inboundReceipts.id, { onDelete: 'set null' }),
    lineId: uuid('line_id').references(() => inboundReceiptLines.id, { onDelete: 'set null' }),
    skuId: uuid('sku_id').references(() => skus.id, { onDelete: 'set null' }),
    warehouseId: uuid('warehouse_id').references(() => warehouses.id, { onDelete: 'set null' }),
    fromLocationId: uuid('from_location_id').references(() => locations.id, { onDelete: 'set null' }),
    toLocationId: uuid('to_location_id').references(() => locations.id, { onDelete: 'set null' }),
    quantity: integer('quantity'),
    method: inboundMethodEnum('method'),
    reason: varchar('reason', { length: 255 }),
    eventId: uuid('event_id').references(() => stockEvents.id, { onDelete: 'set null' }),
    shelfInput: putawayShelfInputEnum('shelf_input'),
    canceledAt: timestamp('canceled_at', { withTimezone: true }),
    canceledBy: uuid('canceled_by'),
    cancelEventId: uuid('cancel_event_id').references(() => stockEvents.id, { onDelete: 'set null' }),
  },
  (t) => ({
    idxInboundWorkTime: index('idx_inbound_work_time').on(t.timestamp),
    idxInboundWorkEvent: index('idx_inbound_work_event')
      .on(t.eventId)
      .where(sql`${t.eventId} IS NOT NULL`),
    idxInboundWorkCancelEvent: index('idx_inbound_work_cancel_event')
      .on(t.cancelEventId)
      .where(sql`${t.cancelEventId} IS NOT NULL`),
  }),
);

/*───────────────────────────
 * AUDIT LOGS
 *──────────────────────────*/
export const auditLogs = pgTable(
  'audit_logs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    eventType: auditEventTypeEnum('event_type').notNull(),
    severity: auditSeverityEnum('severity').notNull().default('INFO'),
    timestamp: timestamp('timestamp', { withTimezone: true }).notNull().defaultNow(),

    // 사용자 정보
    userId: varchar('user_id', { length: 255 }),
    userAgent: text('user_agent'),
    ipAddress: varchar('ip_address', { length: 45 }),

    // 리소스 정보
    resourceType: varchar('resource_type', { length: 100 }), // 'order', 'sku', 'stock' 등
    resourceId: varchar('resource_id', { length: 255 }),
    resourceName: text('resource_name'),

    // 변경 정보 (before/after)
    changesBefore: jsonb('changes_before'),
    changesAfter: jsonb('changes_after'),

    // 컨텍스트 정보
    action: varchar('action', { length: 100 }).notNull(), // 'create', 'update', 'delete' 등
    module: varchar('module', { length: 50 }).notNull(), // 'inventory', 'order', 'fulfillment' 등
    description: text('description'), // 사람이 읽을 수 있는 설명

    // 추가 메타데이터
    metadata: jsonb('metadata'), // 추가적인 컨텍스트 정보
    errorMessage: text('error_message'), // 에러 발생 시
    stackTrace: text('stack_trace'), // 에러 스택 트레이스

    // 상관관계 ID (같은 트랜잭션/요청의 로그들을 그룹화)
    correlationId: varchar('correlation_id', { length: 255 }),

    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => ({
    // 인덱스 생성
    idxAuditTimestamp: index('idx_audit_timestamp').on(t.timestamp.desc()),
    idxAuditEventType: index('idx_audit_event_type').on(t.eventType),
    idxAuditResourceType: index('idx_audit_resource_type').on(t.resourceType),
    idxAuditResourceId: index('idx_audit_resource_id').on(t.resourceId),
    idxAuditModule: index('idx_audit_module').on(t.module),
    idxAuditSeverity: index('idx_audit_severity').on(t.severity),
    idxAuditUserId: index('idx_audit_user_id').on(t.userId),
    idxAuditCorrelationId: index('idx_audit_correlation_id').on(t.correlationId),

    // 복합 인덱스
    idxAuditResourceSearch: index('idx_audit_resource_search').on(t.resourceType, t.resourceId),
    idxAuditTimeModule: index('idx_audit_time_module').on(t.timestamp.desc(), t.module),
  }),
);

/*───────────────────────────
 * PRODUCT-SKU MAPPING SYSTEM
 *──────────────────────────*/

/**
 * 판매상품→재고상품 매핑 규칙 (현재 활성 매핑)
 */
export const productSkuMappings = pgTable(
  'product_sku_mappings',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    productId: varchar('product_id', { length: 255 }).notNull(), // PIM의 판매상품 ID
    version: integer('version').notNull().default(1),
    effectiveFrom: timestamp('effective_from', { withTimezone: true }).notNull().defaultNow(),
    isActive: boolean('is_active').notNull().default(true),
    warehouseId: uuid('warehouse_id')
      .references(() => warehouses.id, { onDelete: 'restrict' })
      .notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    idxProductWarehouse: index('idx_product_sku_mappings_product_warehouse').on(t.productId, t.warehouseId),
    idxActiveVersion: index('idx_product_sku_mappings_active').on(t.productId, t.warehouseId, t.isActive),
  }),
);

export const productSkuMappingItems = pgTable(
  'product_sku_mapping_items',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    mappingId: uuid('mapping_id')
      .references(() => productSkuMappings.id, { onDelete: 'cascade' })
      .notNull(),
    variantId: uuid('variant_id').notNull(),
    skuId: uuid('sku_id')
      .references(() => skus.id, { onDelete: 'restrict' })
      .notNull(),
    qtyPerProduct: integer('qty_per_product').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    idxMapping: index('idx_product_sku_mapping_items_mapping').on(t.mappingId),
    uqMappingVariant: index('uq_product_sku_mapping_items_mapping_variant').on(t.mappingId, t.variantId),
  }),
);

/*───────────────────────────
 * FULFILLMENT ORDER ITEMS (FOI) - 핵심 확장
 *──────────────────────────*/

/**
 * 출고주문 아이템 - SO의 판매상품을 SKU로 변환하여 저장
 */
export const fulfillmentOrderItems = pgTable(
  'fulfillment_order_items',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    fulfillmentOrderId: uuid('fulfillment_order_id')
      .references(() => fulfillmentOrders.id, { onDelete: 'cascade' })
      .notNull(),

    // 추적 정보 (nullable: 명시적 라인 전달 시 SO 정보가 없을 수 있음)
    salesOrderId: varchar('sales_order_id', { length: 255 }), // 원본 SO ID
    salesOrderLineId: varchar('sales_order_line_id', { length: 255 }), // 원본 SOL ID
    variantId: uuid('variant_id'), // PIM Variant ID - 정책 평가용

    // 실제 출고 정보
    skuId: uuid('sku_id')
      .references(() => skus.id, { onDelete: 'restrict' })
      .notNull(),
    qty: integer('qty').notNull(),

    // 진행 상태
    reservedQty: integer('reserved_qty').notNull().default(0),
    pickedQty: integer('picked_qty').notNull().default(0),
    shippedQty: integer('shipped_qty').notNull().default(0),
    canceledQty: integer('canceled_qty').notNull().default(0),
    status: varchar('status', { length: 32 }).notNull().default('pending'),
    // 재고 배정 순위 — priority(우선) · normal(보통) · low(후순위) · hold(보류)
    allocationTier: varchar('allocation_tier', { length: 16 }).$type<AllocationTier>().notNull().default('normal'),
    // #1542 제외만 구별한다. 기존 `hold` 등급을 제외로 오인하지 않고, 풀 때 이전 등급으로 돌린다.
    allocationExcludePreviousTier: varchar('allocation_exclude_previous_tier', { length: 16 }).$type<AllocationTier>(),
    allocationExcludeReason: varchar('allocation_exclude_reason', { length: 500 }),
    allocationExcludedAt: timestamp('allocation_excluded_at', { withTimezone: true }),

    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    ckAllocationTier: check(
      'ck_fulfillment_order_items_allocation_tier',
      sql`${t.allocationTier} IN ('priority', 'normal', 'low', 'hold')`,
    ),
    ckAllocationExcludePriorTier: check(
      'ck_fulfillment_order_items_allocation_exclude_prior_tier',
      sql`(${t.allocationExcludePreviousTier} IS NULL AND ${t.allocationExcludedAt} IS NULL AND ${t.allocationExcludeReason} IS NULL) OR (${t.allocationExcludePreviousTier} IS NOT NULL AND ${t.allocationExcludePreviousTier} IN ('priority', 'normal', 'low') AND ${t.allocationTier} = 'hold' AND ${t.allocationExcludedAt} IS NOT NULL AND ${t.allocationExcludeReason} IS NOT NULL AND btrim(${t.allocationExcludeReason}) <> '')`,
    ),
    idxFulfillmentOrder: index('idx_fulfillment_order_items_fo').on(t.fulfillmentOrderId),
    idxSalesOrder: index('idx_fulfillment_order_items_so').on(t.salesOrderId),
    idxSku: index('idx_fulfillment_order_items_sku').on(t.skuId),
    idxVariant: index('idx_fulfillment_order_items_variant').on(t.variantId),
    // #1063: 라인 구성 변경으로 SKU 가 빠지면 그 항목의 수요는 0 이 된다 — canceledQty 는 고객 취소 전용이라 qty 를 줄인다
    ckQtyNonnegative: check('ck_fulfillment_order_items_qty_nonnegative', sql`${t.qty} >= 0`),
    ckProgressNonnegative: check(
      'ck_fulfillment_order_items_progress_nonnegative',
      sql`${t.reservedQty} >= 0 AND ${t.pickedQty} >= 0 AND ${t.shippedQty} >= 0 AND ${t.canceledQty} >= 0`,
    ),
    ckSettledWithinQty: check(
      'ck_fulfillment_order_items_settled_within_qty',
      sql`${t.shippedQty} + ${t.canceledQty} <= ${t.qty}`,
    ),
  }),
);

/*───────────────────────────
 * INSPECTION (검수) — inspection_issues 만 영속(세션/아이템 폐기, 박스 라인으로 흡수)
 *──────────────────────────*/

// 검수 이슈 (불량/수량불일치 등). FOI 단위 누적 기록
export const inspectionIssues = pgTable(
  'inspection_issues',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    foiId: uuid('foi_id')
      .references(() => fulfillmentOrderItems.id, { onDelete: 'cascade' })
      .notNull(),
    // 구 sessionId(→inspection_sessions, 폐기) → 박스 참조.
    shipmentId: uuid('shipment_id').references(() => shipments.id, { onDelete: 'set null' }),
    type: varchar('type', { length: 32 }).notNull(), // quantity_mismatch | quality_issue | damage | wrong_item | other
    severity: varchar('severity', { length: 16 }).notNull(), // minor | major | critical
    description: text('description').notNull().default(''),
    qty: integer('qty'),
    inspectorUserId: varchar('inspector_user_id', { length: 255 }),
    photos: jsonb('photos').$type<string[]>(),
    reportedAt: timestamp('reported_at', { withTimezone: true }).notNull().defaultNow(),
    resolvedAt: timestamp('resolved_at', { withTimezone: true }),
    resolution: text('resolution'),
  },
  (t) => ({
    idxFoi: index('idx_inspection_issues_foi').on(t.foiId),
    idxShipment: index('idx_inspection_issues_shipment').on(t.shipmentId),
  }),
);

/*───────────────────────────
 * OUTBOUND BATCH SYSTEM
 *──────────────────────────*/

export const outboundBatches = pgTable(
  'outbound_batches',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    batchNumber: varchar('batch_number', { length: 64 }).notNull().unique(),
    warehouseId: uuid('warehouse_id')
      .references(() => warehouses.id, { onDelete: 'restrict' })
      .notNull(),
    status: batchStatusEnum('status').notNull().default('created'),
    pickingMethod: pickingMethodEnum('picking_method').notNull(),
    // multi_order(pick_to_tote) 전용 — 카트에 달린 바구니 수 = 배치 송장 수 상한.
    // aggregate_then_sort 의 큰 카트에는 바구니가 없다(부피·무게가 상한이라 정형화 불가).
    cartCapacity: integer('cart_capacity'),
    name: varchar('name', { length: 255 }),
    // Task 25 contract: assignedTo/totalItems/totalQty 제거 (writer 0 또는 상수 insert 뿐, reader 없음).
    scheduledPickingAt: timestamp('scheduled_picking_at', { withTimezone: true }),
    startedAt: timestamp('started_at', { withTimezone: true }),
    canceledAt: timestamp('canceled_at', { withTimezone: true }),

    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    completedAt: timestamp('completed_at', { withTimezone: true }),
  },
  (t) => ({
    idxWarehouseStatus: index('idx_outbound_batches_warehouse_status').on(t.warehouseId, t.status),
    idxBatchNumber: index('idx_outbound_batches_number').on(t.batchNumber),
    // multi_order(pick_to_tote) 배치는 카트 바구니 수 = 담을 수 있는 송장 수 상한이다.
    // `::text` 캐스팅은 필수다. enum 리터럴로 직접 비교하면, 같은 마이그레이션 트랜잭션에서
    // ADD VALUE 된 'multi_order' 를 쓰는 셈이라 Postgres 가 거부한다
    // (unsafe use of new value of enum type). drizzle 은 대기 중인 마이그레이션 파일
    // 전부를 하나의 트랜잭션에 묶으므로(pg-core/dialect.js:60) 파일을 나눠도 해결되지 않는다.
    ckCartCapacity: check(
      'ck_outbound_batches_cart_capacity',
      sql`${t.pickingMethod}::text <> 'multi_order' OR (${t.cartCapacity} IS NOT NULL AND ${t.cartCapacity} >= 1)`,
    ),
  }),
);

// Task 25 contract: fulfillment_order_batches(FO↔batch 링크 테이블) 제거 — non-spec 사용 0.
// V2 batch 단위는 FO 가 아니라 shipment 다(outbound_batch_work_items). outbound_batches 는 존치.

/*───────────────────────────
 * OUTBOUND V2 EXPAND MODEL
 * Additive foundation for idempotent shipment planning, custody and dispatch.
 *──────────────────────────*/

export const fulfillmentCommandRequests = pgTable(
  'fulfillment_command_requests',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    commandType: varchar('command_type', { length: 128 }).notNull(),
    idempotencyKey: varchar('idempotency_key', { length: 255 }).notNull(),
    requestHash: varchar('request_hash', { length: 64 }).notNull(),
    status: fulfillmentCommandRequestStatusEnum('status').notNull().default('pending'),
    resourceType: varchar('resource_type', { length: 64 }),
    resourceId: uuid('resource_id'),
    // Polymorphic correlation to shipment_operations (구 invoice_operations 대상은 contract phase 에서 드롭됨).
    // command handlers validate operationId against resourceType inside their transaction.
    operationId: uuid('operation_id'),
    attemptId: uuid('attempt_id').references(() => dispatchAttempts.id, { onDelete: 'restrict' }),
    responseSnapshot: jsonb('response_snapshot'),
    lastError: text('last_error'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    completedAt: timestamp('completed_at', { withTimezone: true }),
  },
  (t) => ({
    uqCommandIdempotency: unique('uq_fulfillment_command_idempotency').on(t.commandType, t.idempotencyKey),
    idxCommandStatus: index('idx_fulfillment_command_status').on(t.status, t.createdAt),
    idxCommandOperation: index('idx_fulfillment_command_operation').on(t.operationId),
    idxCommandAttempt: index('idx_fulfillment_command_attempt').on(t.attemptId),
    // 물류앱 기기가 올린 결과 모름을 요청 키만으로 판정한다(어느 명령인지 모른다)
    idxCommandKey: index('idx_fulfillment_command_key').on(t.idempotencyKey),
    ckCommandRequestHash: check('ck_fulfillment_command_request_hash', sql`length(${t.requestHash}) = 64`),
    ckCommandCompletion: check(
      'ck_fulfillment_command_completion',
      sql`${t.status} <> 'completed' OR (${t.completedAt} IS NOT NULL AND ${t.responseSnapshot} IS NOT NULL)`,
    ),
    ckCommandFailure: check(
      'ck_fulfillment_command_failure',
      sql`${t.status} <> 'failed' OR ${t.lastError} IS NOT NULL`,
    ),
  }),
);

/**
 * 물류앱 출고 저장(스캔·강제출고)이 관리자 손이 필요한 사유로 거절된 기록. 거절된 명령은 통째로 되돌려지므로
 * 그 트랜잭션 밖에서 따로 남긴다. 지우지 않고, 지금 보일지는 읽을 때 상자·작업 항목·뒤 명령으로 판정한다.
 */
export const outboundScanRejections = pgTable(
  'outbound_scan_rejections',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    shipmentId: uuid('shipment_id')
      .notNull()
      .references(() => shipments.id, { onDelete: 'cascade' }),
    workItemId: uuid('work_item_id').references(() => outboundBatchWorkItems.id, { onDelete: 'set null' }),
    /** 기록할 때의 상자 상태 — 상태가 바뀌면 이 기록은 지난 일이다. */
    shipmentStatus: shipmentStatusEnum('shipment_status').notNull(),
    commandType: varchar('command_type', { length: 128 }).notNull(),
    idempotencyKey: varchar('idempotency_key', { length: 255 }).notNull(),
    code: varchar('code', { length: 128 }).notNull(),
    reasonCode: varchar('reason_code', { length: 128 }),
    barcode: varchar('barcode', { length: 255 }),
    /** 찍은 바코드를 출고 스캔과 같은 규칙으로 푼 SKU — 풀리지 않으면 비운다. */
    skuId: uuid('sku_id').references(() => skus.id, { onDelete: 'set null' }),
    quantity: integer('quantity'),
    actorId: varchar('actor_id', { length: 255 }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    uqRejectionCommand: unique('uq_outbound_scan_rejection_command').on(t.commandType, t.idempotencyKey),
    idxRejectionShipment: index('idx_outbound_scan_rejection_shipment').on(t.shipmentId, t.createdAt),
  }),
);

/**
 * 물류앱 기기가 올린 «결과 모름» 작업 — 응답을 못 받아 기기에만 남은 쓰기. 기기가 연결될 때마다 지금 남은 것을 통째로 올리고,
 * 목록에서 빠진 것은 기기가 스스로 정리한 것이다. 반영 여부는 이 표가 아니라 요청 키 기록(멱등 표)으로 판정한다.
 */
export const deviceUnresolvedOperations = pgTable(
  'device_unresolved_operations',
  {
    /** 기기가 그 쓰기에 붙인 요청 키 */
    operationKey: varchar('operation_key', { length: 255 }).primaryKey(),
    deviceId: uuid('device_id').notNull(),
    deviceKind: varchar('device_kind', { length: 16 }).$type<'station' | 'handheld'>().notNull(),
    actorId: varchar('actor_id', { length: 255 }).notNull(),
    workerName: varchar('worker_name', { length: 100 }),
    method: varchar('method', { length: 10 }).notNull(),
    path: varchar('path', { length: 500 }).notNull(),
    /** 기기가 붙인 표시 — 작업 이름(입고·출고 등)과 대상(상품·수량) */
    workName: varchar('work_name', { length: 50 }).notNull(),
    summary: varchar('summary', { length: 300 }),
    deviceStatus: varchar('device_status', { length: 16 }).notNull(),
    attempts: integer('attempts').notNull().default(0),
    errorCode: varchar('error_code', { length: 128 }),
    /** 기기 시계로 그 작업을 처음 기록한 시각 */
    recordedAt: timestamp('recorded_at', { withTimezone: true }).notNull(),
    firstReportedAt: timestamp('first_reported_at', { withTimezone: true }).notNull().defaultNow(),
    lastReportedAt: timestamp('last_reported_at', { withTimezone: true }).notNull().defaultNow(),
    resolvedAt: timestamp('resolved_at', { withTimezone: true }),
    resolution: varchar('resolution', { length: 16 }).$type<'device' | 'abandoned' | 'dismissed'>(),
    resolvedBy: varchar('resolved_by', { length: 255 }),
  },
  (t) => ({
    idxDeviceOpen: index('idx_device_unresolved_device').on(t.deviceId, t.actorId),
    idxOpen: index('idx_device_unresolved_open')
      .on(t.lastReportedAt)
      .where(sql`${t.resolvedAt} IS NULL`),
    ckResolution: check('ck_device_unresolved_resolution', sql`(${t.resolvedAt} IS NULL) = (${t.resolution} IS NULL)`),
  }),
);

/** 기기·작업자마다 마지막으로 받은 보고 번호 — 늦게 도착한 옛 보고가 기기가 이미 정리한 것을 다시 열지 않게 */
export const deviceReportMarks = pgTable(
  'device_report_marks',
  {
    deviceId: uuid('device_id').notNull(),
    actorId: varchar('actor_id', { length: 255 }).notNull(),
    reportSeq: bigint('report_seq', { mode: 'number' }).notNull(),
    reportedAt: timestamp('reported_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    pk: primaryKey({ columns: [t.deviceId, t.actorId] }),
  }),
);

/**
 * 관리자가 버린 요청 키 — 이 키로 오는 쓰기는 반영하지 않는다. 키를 쓰는 요청과 버리기는 같은 키 잠금으로 줄을 서므로
 * 이미 반영된 키는 버려지지 않고, 버린 뒤에 오는 요청은 반영되지 않는다.
 */
export const abandonedOperationKeys = pgTable('abandoned_operation_keys', {
  operationKey: varchar('operation_key', { length: 255 }).primaryKey(),
  abandonedBy: varchar('abandoned_by', { length: 255 }).notNull(),
  abandonedAt: timestamp('abandoned_at', { withTimezone: true }).notNull().defaultNow(),
});

export const shipmentOperations = pgTable(
  'shipment_operations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    type: shipmentOperationTypeEnum('type').notNull(),
    status: shipmentOperationStatusEnum('status').notNull().default('pending'),
    operatorId: uuid('operator_id').notNull(),
    reason: varchar('reason', { length: 500 }).notNull(),
    reasonCode: varchar('reason_code', { length: 64 }),
    requestChannel: varchar('request_channel', { length: 32 }),
    csCaseId: uuid('cs_case_id'),
    note: text('note'),
    idempotencyKey: varchar('idempotency_key', { length: 255 }).notNull(),
    requestHash: varchar('request_hash', { length: 64 }).notNull(),
    beforeManifestSnapshot: jsonb('before_manifest_snapshot'),
    afterManifestSnapshot: jsonb('after_manifest_snapshot'),
    lastError: text('last_error'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    completedAt: timestamp('completed_at', { withTimezone: true }),
  },
  (t) => ({
    uqShipmentOperationIdempotency: unique('uq_shipment_operation_idempotency').on(t.type, t.idempotencyKey),
    // Allows immutable picking-plan retirement history to prove that its owner
    // is the exact shipment operation/type pair, not merely an arbitrary UUID.
    uqShipmentOperationIdType: unique('uq_shipment_operations_id_type').on(t.id, t.type),
    idxShipmentOperationStatus: index('idx_shipment_operation_status').on(t.status, t.createdAt),
    ckShipmentOperationRequestHash: check('ck_shipment_operation_request_hash', sql`length(${t.requestHash}) = 64`),
    ckShipmentOperationCompletion: check(
      'ck_shipment_operation_completion',
      sql`${t.status} <> 'completed' OR ${t.completedAt} IS NOT NULL`,
    ),
    ckShipmentOperationErrorContext: check(
      'ck_shipment_operation_error_context',
      sql`${t.status} NOT IN ('failed', 'recovery_required') OR ${t.lastError} IS NOT NULL`,
    ),
  }),
);

export const shipmentOperationMembers = pgTable(
  'shipment_operation_members',
  {
    operationId: uuid('operation_id')
      .references(() => shipmentOperations.id, { onDelete: 'restrict' })
      .notNull(),
    shipmentId: uuid('shipment_id')
      .references(() => shipments.id, { onDelete: 'restrict' })
      .notNull(),
    role: shipmentOperationMemberRoleEnum('role').notNull(),
    beforeManifestVersion: integer('before_manifest_version'),
    afterManifestVersion: integer('after_manifest_version'),
    beforeManifestSnapshot: jsonb('before_manifest_snapshot'),
    afterManifestSnapshot: jsonb('after_manifest_snapshot'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    pk: primaryKey(t.operationId, t.shipmentId, t.role),
    idxShipmentOperationMemberShipment: index('idx_shipment_operation_members_shipment').on(t.shipmentId),
    ckShipmentOperationVersions: check(
      'ck_shipment_operation_member_versions',
      sql`(${t.beforeManifestVersion} IS NULL OR ${t.beforeManifestVersion} > 0)
        AND (${t.afterManifestVersion} IS NULL OR ${t.afterManifestVersion} > 0)`,
    ),
  }),
);

/**
 * 재고 배정 순위 변경 기록. 행 하나 = 사람이 한 번 내린 «순위 바꾸기» 명령 하나.
 * 사유 칼럼은 shipment_operations 와 같은 뜻이다. 되돌려 쓰는 일 없는 기록이라 지우지 않는다.
 */
export const allocationTierChanges = pgTable(
  'allocation_tier_changes',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    actorId: uuid('actor_id').notNull(),
    reason: varchar('reason', { length: 500 }).notNull(),
    reasonCode: varchar('reason_code', { length: 64 }),
    requestChannel: varchar('request_channel', { length: 32 }),
    csCaseId: uuid('cs_case_id'),
    note: text('note'),
    idempotencyKey: varchar('idempotency_key', { length: 255 }).notNull(),
    // 미리보기에서 받은 토큰 — 적용 때 같은 계산인지 맞춰 본다
    previewToken: varchar('preview_token', { length: 64 }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    uqIdempotency: unique('uq_allocation_tier_changes_idempotency').on(t.idempotencyKey),
  }),
);

/** 순위 변경 하나가 바꾼 출고주문 항목과 그 전후 순위. */
export const allocationTierChangeItems = pgTable(
  'allocation_tier_change_items',
  {
    changeId: uuid('change_id')
      .references(() => allocationTierChanges.id, { onDelete: 'cascade' })
      .notNull(),
    fulfillmentOrderItemId: uuid('fulfillment_order_item_id')
      .references(() => fulfillmentOrderItems.id, { onDelete: 'restrict' })
      .notNull(),
    fromTier: varchar('from_tier', { length: 16 }).$type<AllocationTier>().notNull(),
    toTier: varchar('to_tier', { length: 16 }).$type<AllocationTier>().notNull(),
  },
  (t) => ({
    pk: primaryKey(t.changeId, t.fulfillmentOrderItemId),
    ckFromTier: check(
      'ck_allocation_tier_change_items_from_tier',
      sql`${t.fromTier} IN ('priority', 'normal', 'low', 'hold')`,
    ),
    ckToTier: check(
      'ck_allocation_tier_change_items_to_tier',
      sql`${t.toTier} IN ('priority', 'normal', 'low', 'hold')`,
    ),
  }),
);

/** 순위 변경이 다시 맞춘 결과로 상자 줄의 예약 수량이 바뀐 자국(전후 수량). */
export const allocationTierChangeEffects = pgTable(
  'allocation_tier_change_effects',
  {
    changeId: uuid('change_id')
      .references(() => allocationTierChanges.id, { onDelete: 'cascade' })
      .notNull(),
    shipmentLineId: uuid('shipment_line_id')
      .references(() => shipmentLines.id, { onDelete: 'restrict' })
      .notNull(),
    shipmentId: uuid('shipment_id').notNull(),
    skuId: uuid('sku_id').notNull(),
    warehouseId: uuid('warehouse_id').notNull(),
    fromQty: integer('from_qty').notNull(),
    toQty: integer('to_qty').notNull(),
  },
  (t) => ({
    pk: primaryKey(t.changeId, t.shipmentLineId),
    idxShipment: index('idx_allocation_tier_change_effects_shipment').on(t.shipmentId),
    ckQtyNonnegative: check('ck_allocation_tier_change_effects_qty', sql`${t.fromQty} >= 0 AND ${t.toQty} >= 0`),
  }),
);

export const waybillStatusEnum = pgEnum('waybill_status', [
  'pending',
  'allocated',
  'registered',
  'used',
  'voided',
  'failed',
  'abandoned',
]);
export const waybillSourceEnum = pgEnum('waybill_source', ['carrier', 'manual']);

export const waybills = pgTable(
  'waybills',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    shipmentId: uuid('shipment_id')
      .references(() => shipments.id, { onDelete: 'restrict' })
      .notNull(),
    source: waybillSourceEnum('source').notNull(),
    carrier: carrierEnum('carrier').notNull(),
    status: waybillStatusEnum('status').notNull().default('pending'),
    trackingNo: varchar('tracking_no', { length: 128 }),
    custOrdNo: varchar('cust_ord_no', { length: 30 }),
    labelData: jsonb('label_data'),
    // 발급 때 한진에 보낸 보내는 분. 재시도·라벨이 이 값을 다시 쓴다(발급 뒤 프로필을 고쳐도 등록값과 어긋나지 않게)
    senderSnapshot: jsonb('sender_snapshot'),
    manifestVersion: integer('manifest_version').notNull(),
    recipientHash: varchar('recipient_hash', { length: 64 }).notNull(),
    lastError: text('last_error'),
    attempts: integer('attempts').notNull().default(0),
    // 일시적 거절(한진 ERROR-05 일일한도 / ERROR-06 지역통제) 전용 카운터. `attempts` 와 분리한 이유는
    // 의미가 다르기 때문이다 — `attempts` 는 「채번이 됐는지 모른다」(unknown_outcome), 이쪽은
    // 「확실히 안 됐고 시간이 지나면 풀린다」. 섞으면 일시적 사유가 pending CAP 을 갉아먹어
    // 자동 abandon 을 앞당긴다.
    transientAttempts: integer('transient_attempts').notNull().default(0),
    // 이 시각 전에는 재시도하지 않는다. 지금은 발급 배치가 이 값을 보고 re-drive 여부를 정하고,
    // 나중에 무인 폴러를 붙이면 같은 컬럼을 그대로 쓴다.
    nextAttemptAt: timestamp('next_attempt_at', { withTimezone: true }),
    issuedAt: timestamp('issued_at', { withTimezone: true }),
    voidedAt: timestamp('voided_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    idxShipment: index('idx_waybills_shipment').on(t.shipmentId),
    idxStatus: index('idx_waybills_status').on(t.status),
    idxTrackingNo: index('idx_waybills_tracking_no').on(t.trackingNo),
    // shipment 당 활성 운송장 1개. 종료 3상태(voided/failed/abandoned) 슬롯 해제.
    uqActivePerShipment: uniqueIndex('uq_waybills_shipment_active')
      .on(t.shipmentId)
      .where(sql`${t.status} NOT IN ('voided', 'failed', 'abandoned')`),
    // live 운송장 사이에서만 trackingNo 유일(멱등 앵커). 종료 상태 제외라 오void 번호 재등록 허용.
    uqLiveTrackingNo: uniqueIndex('uq_waybills_tracking_live')
      .on(t.trackingNo)
      .where(sql`${t.trackingNo} IS NOT NULL AND ${t.status} NOT IN ('voided', 'failed', 'abandoned')`),
    ckTrackingPresent: check(
      'ck_waybills_tracking_present',
      sql`${t.status} NOT IN ('allocated', 'registered', 'used') OR ${t.trackingNo} IS NOT NULL`,
    ),
    ckManualStatus: check(
      'ck_waybills_manual_status',
      sql`${t.source} <> 'manual' OR ${t.status} IN ('registered', 'used', 'voided')`,
    ),
    ckAttempts: check('ck_waybills_attempts', sql`${t.attempts} >= 0`),
    ckTransientAttempts: check('ck_waybills_transient_attempts', sql`${t.transientAttempts} >= 0`),
    ckRecipientHash: check('ck_waybills_recipient_hash', sql`length(${t.recipientHash}) = 64`),
    ckManifestVersion: check('ck_waybills_manifest_version', sql`${t.manifestVersion} > 0`),
  }),
);

/**
 * 송장 출력 기록(스펙 §10.3) — 앱이 프린터 전송에 성공한 뒤에만 남긴다. 박스(shipment) 단위다: 박스가 다른 배치로
 * 옮겨 가 배정이 바뀌면 지문이 달라지므로 따로 무효화할 것이 없다. 같은 내용(지문)을 다시 출력하면 새 행이 아니라
 * printed_at 을 갱신한다 — «마지막 출력»은 printed_at 으로 가린다(A→B→A 로 되돌아온 박스).
 */
export const waybillLabelPrints = pgTable(
  'waybill_label_prints',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    shipmentId: uuid('shipment_id')
      .references(() => shipments.id, { onDelete: 'restrict' })
      .notNull(),
    fingerprint: varchar('fingerprint', { length: 64 }).notNull(),
    revision: integer('revision').notNull(),
    // «바뀐 줄» 표시용 — 그 판에 찍힌 품목 줄(로케이션·SKU·이름·수량).
    itemsSnapshot: jsonb('items_snapshot').notNull(),
    printedBy: uuid('printed_by').notNull(),
    printedAt: timestamp('printed_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    uqShipmentFingerprint: unique('uq_waybill_label_prints_shipment_fingerprint').on(t.shipmentId, t.fingerprint),
    uqShipmentRevision: unique('uq_waybill_label_prints_shipment_revision').on(t.shipmentId, t.revision),
    ckRevision: check('ck_waybill_label_prints_revision', sql`${t.revision} >= 1`),
    ckFingerprint: check('ck_waybill_label_prints_fingerprint', sql`length(${t.fingerprint}) = 64`),
  }),
);

// CS 가 창고에 «같은 번호로 송장을 다시 뽑아 달라»고 남긴 요청. 번호를 새로 내지 않고, 라벨 내용도 담지 않는다.
export const waybillPrintRequests = pgTable(
  'waybill_print_requests',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    shipmentId: uuid('shipment_id')
      .references(() => shipments.id, { onDelete: 'restrict' })
      .notNull(),
    // 화면이 누를 때마다 만든다. 응답을 잃고 같은 키로 다시 보내면, 그사이 닫혔어도 처음 요청을 돌려준다.
    requestKey: uuid('request_key').notNull(),
    requestedBy: uuid('requested_by').notNull(),
    requestedAt: timestamp('requested_at', { withTimezone: true }).notNull().defaultNow(),
    // 창고에서 출력을 누른 횟수. 두 사람이 같은 값을 보고 누르면 한쪽만 이긴다.
    attempts: integer('attempts').notNull().default(0),
    lastAttemptBy: uuid('last_attempt_by'),
    lastAttemptAt: timestamp('last_attempt_at', { withTimezone: true }),
    // NULL 이면 아직 열린 요청이다.
    outcome: varchar('outcome', { length: 16 }).$type<'printed' | 'not_printed' | 'canceled'>(),
    closedBy: uuid('closed_by'),
    closedAt: timestamp('closed_at', { withTimezone: true }),
  },
  (t) => ({
    uqRequestKey: unique('uq_waybill_print_requests_key').on(t.requestKey),
    uqOpenPerShipment: uniqueIndex('uq_waybill_print_requests_open')
      .on(t.shipmentId)
      .where(sql`${t.outcome} IS NULL`),
    idxShipmentRequested: index('idx_waybill_print_requests_shipment').on(t.shipmentId, t.requestedAt),
    ckAttempts: check('ck_waybill_print_requests_attempts', sql`${t.attempts} >= 0`),
    ckOutcome: check(
      'ck_waybill_print_requests_outcome',
      sql`${t.outcome} IS NULL OR ${t.outcome} IN ('printed', 'not_printed', 'canceled')`,
    ),
    ckClosed: check(
      'ck_waybill_print_requests_closed',
      sql`(${t.outcome} IS NULL) = (${t.closedAt} IS NULL) AND (${t.outcome} IS NULL) = (${t.closedBy} IS NULL)`,
    ),
  }),
);

// 임시: WMS 출고가 시작되면 지운다(셀메이트 송장 업로드). 셀메이트로 나간 주문의 송장을 주문 단위로 담는다 —
// WMS 송장(waybills)은 상자당 활성 1개라 한 주문에 송장 둘인 셀메이트 출고를 담지 못한다.
export const sellmateWaybillUploads = pgTable('sellmate_waybill_uploads', {
  id: uuid('id').primaryKey().defaultRandom(),
  fileName: varchar('file_name', { length: 255 }).notNull(),
  uploadedBy: uuid('uploaded_by'),
  uploadedByName: varchar('uploaded_by_name', { length: 100 }),
  orderCount: integer('order_count').notNull(),
  waybillCount: integer('waybill_count').notNull(),
  errorCount: integer('error_count').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

// 임시: WMS 출고가 시작되면 지운다(셀메이트 송장 업로드)
export const sellmateWaybills = pgTable(
  'sellmate_waybills',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    salesOrderId: uuid('sales_order_id')
      .references(() => salesOrders.id, { onDelete: 'restrict' })
      .notNull(),
    carrier: carrierEnum('carrier').notNull(),
    trackingNo: varchar('tracking_no', { length: 128 }).notNull(),
    // 정정(교체·옮기기)이 만든 행은 올린 파일이 없다 — 그 행을 만든 정정은 corrections.new_waybill_id 가 가리킨다
    uploadId: uuid('upload_id').references(() => sellmateWaybillUploads.id, { onDelete: 'restrict' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    // 무효가 된 번호는 지우지 않고 남긴다 — 현재 배송·가드·업로드 판정은 무효가 아닌 행만 본다
    voidedAt: timestamp('voided_at', { withTimezone: true }),
    voidedBy: uuid('voided_by'),
  },
  (t) => ({
    idxSalesOrder: index('idx_sellmate_waybills_sales_order').on(t.salesOrderId),
    // 합포장이면 한 번호가 여러 주문에 붙는다 — 한 주문에는 한 번호가 한 행이다(무효가 돼도). 같은 파일을 다시 올려도 늘지 않는 멱등 앵커.
    // 옛 Core 는 ON CONFLICT (tracking_no) 라 이 인덱스로 바뀐 뒤엔 업로드가 깨진다 — deploy → migrate
    uqTrackingOrder: uniqueIndex('uq_sellmate_waybills_tracking_order').on(t.trackingNo, t.salesOrderId),
    ckVoided: check('ck_sellmate_waybills_voided', sql`(${t.voidedAt} IS NULL) = (${t.voidedBy} IS NULL)`),
  }),
);

// 임시: WMS 출고가 시작되면 지운다. 업로드 송장에 담긴 상품 — 행이 없는 송장은 담긴 상품을 모르는 송장이다
export const sellmateWaybillItems = pgTable(
  'sellmate_waybill_items',
  {
    waybillId: uuid('waybill_id')
      .references(() => sellmateWaybills.id, { onDelete: 'cascade' })
      .notNull(),
    salesOrderLineId: uuid('sales_order_line_id')
      .references(() => salesOrderLines.id, { onDelete: 'cascade' })
      .notNull(),
    quantity: integer('quantity').notNull(),
  },
  (t) => ({
    pk: primaryKey({ columns: [t.waybillId, t.salesOrderLineId] }),
    idxLine: index('idx_sellmate_waybill_items_line').on(t.salesOrderLineId),
    ckQuantity: check('ck_sellmate_waybill_items_quantity', sql`${t.quantity} > 0`),
  }),
);

export const sellmateWaybillCorrectionKindEnum = pgEnum('sellmate_waybill_correction_kind', [
  'void',
  'restore',
  'replace',
  'reassign',
]);

// 임시: WMS 출고가 시작되면 지운다. 업로드 송장 정정의 불변 이력 — 고치거나 지우지 않는다.
// 같은 담당자의 같은 요청 키는 한 번만 적용된다(키 원문은 두지 않고 sha256 만, 바디가 다르면 거절).
export const sellmateWaybillCorrections = pgTable(
  'sellmate_waybill_corrections',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    kind: sellmateWaybillCorrectionKindEnum('kind').notNull(),
    waybillId: uuid('waybill_id')
      .references(() => sellmateWaybills.id, { onDelete: 'restrict' })
      .notNull(),
    newWaybillId: uuid('new_waybill_id').references(() => sellmateWaybills.id, { onDelete: 'restrict' }),
    fromSalesOrderId: uuid('from_sales_order_id')
      .references(() => salesOrders.id, { onDelete: 'restrict' })
      .notNull(),
    toSalesOrderId: uuid('to_sales_order_id').references(() => salesOrders.id, { onDelete: 'restrict' }),
    fromCarrier: carrierEnum('from_carrier').notNull(),
    fromTrackingNo: varchar('from_tracking_no', { length: 128 }).notNull(),
    toCarrier: carrierEnum('to_carrier'),
    toTrackingNo: varchar('to_tracking_no', { length: 128 }),
    reason: varchar('reason', { length: 500 }).notNull(),
    actorId: uuid('actor_id').notNull(),
    actorName: varchar('actor_name', { length: 100 }),
    keyHash: char('key_hash', { length: 64 }).notNull(),
    requestHash: char('request_hash', { length: 64 }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    uqActorKey: unique('uq_sellmate_waybill_corrections_actor_key').on(t.actorId, t.keyHash),
    idxWaybill: index('idx_sellmate_waybill_corrections_waybill').on(t.waybillId, t.createdAt),
    idxFromOrder: index('idx_sellmate_waybill_corrections_from_order').on(t.fromSalesOrderId, t.createdAt),
    ckReason: check('ck_sellmate_waybill_corrections_reason', sql`length(btrim(${t.reason})) > 0`),
    // 교체·옮기기만 새 행을 만든다
    ckNewWaybill: check(
      'ck_sellmate_waybill_corrections_new_waybill',
      // 새 행은 번호를 바꾼 교체만 만든다(옮기기·택배사만 교체는 같은 행을 고친다)
      sql`${t.newWaybillId} IS NULL OR ${t.kind} = 'replace'`,
    ),
  }),
);

/** Durable external-boundary record used only by the demo carrier provider. */
export const demoCarrierShipments = pgTable(
  'demo_carrier_shipments',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    requestKey: varchar('request_key', { length: 128 }).notNull(),
    requestHash: varchar('request_hash', { length: 64 }).notNull(),
    waybillNo: varchar('waybill_no', { length: 128 }).notNull(),
    labelData: jsonb('label_data').$type<Record<string, unknown>>().notNull(),
    status: varchar('status', { length: 20 }).notNull().default('allocated'),
    registeredAt: timestamp('registered_at', { withTimezone: true }),
    canceledAt: timestamp('canceled_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    uqDemoCarrierRequestKey: unique('uq_demo_carrier_request_key').on(t.requestKey),
    uqDemoCarrierWaybillNo: unique('uq_demo_carrier_waybill_no').on(t.waybillNo),
    ckDemoCarrierRequestHash: check('ck_demo_carrier_request_hash', sql`length(${t.requestHash}) = 64`),
    ckDemoCarrierStatus: check('ck_demo_carrier_status', sql`${t.status} IN ('allocated', 'registered', 'canceled')`),
  }),
);

export const outboundBatchWorkItems = pgTable(
  'outbound_batch_work_items',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    batchId: uuid('batch_id')
      .references(() => outboundBatches.id, { onDelete: 'restrict' })
      .notNull(),
    shipmentId: uuid('shipment_id')
      .references(() => shipments.id, { onDelete: 'restrict' })
      .notNull(),
    status: outboundBatchWorkItemStatusEnum('status').notNull().default('queued'),
    pickerId: uuid('picker_id'),
    pickerClaimedAt: timestamp('picker_claimed_at', { withTimezone: true }),
    pickerReleasedAt: timestamp('picker_released_at', { withTimezone: true }),
    packerId: uuid('packer_id'),
    packerClaimedAt: timestamp('packer_claimed_at', { withTimezone: true }),
    packerReleasedAt: timestamp('packer_released_at', { withTimezone: true }),
    handedOffAt: timestamp('handed_off_at', { withTimezone: true }),
    completedAt: timestamp('completed_at', { withTimezone: true }),
    leaseExpiresAt: timestamp('lease_expires_at', { withTimezone: true }),
    leaseVersion: integer('lease_version').notNull().default(0),
    exclusionReason: text('exclusion_reason'),
    recoveryReason: text('recovery_reason'),
    exitTo: outboundWorkItemExitToEnum('exit_to'),
    waitingOperationId: uuid('waiting_operation_id').references(() => shipmentOperations.id, {
      onDelete: 'restrict',
    }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    uqActiveWorkItemPerShipment: uniqueIndex('uq_outbound_work_item_active_shipment')
      .on(t.shipmentId)
      .where(sql`${t.status} NOT IN ('completed', 'excluded')`),
    idxOutboundWorkItemBatchStatus: index('idx_outbound_work_items_batch_status').on(t.batchId, t.status),
    idxOutboundWorkItemWaitingOperation: index('idx_outbound_work_items_waiting_operation').on(t.waitingOperationId),
    ckOutboundWorkItemLeaseVersion: check('ck_outbound_work_items_lease_version', sql`${t.leaseVersion} >= 0`),
    ckOutboundWorkItemExclusion: check(
      'ck_outbound_work_items_exclusion',
      sql`${t.status} <> 'excluded' OR ${t.exclusionReason} IS NOT NULL`,
    ),
    ckOutboundWorkItemRecovery: check(
      'ck_outbound_work_items_recovery',
      sql`${t.status} <> 'short_pick_recovery' OR ${t.recoveryReason} IS NOT NULL`,
    ),
    // withdrawing 은 같은 마이그레이션에서 ADD VALUE 한 값이라 텍스트로 비교한다(enum 함정, 스펙 §11).
    // 나간 뒤(excluded)에도 exit_to 는 남긴다 — 송장 스캔(withdrawn)과 감사가 읽는다.
    ckOutboundWorkItemWithdrawingExit: check(
      'ck_outbound_work_items_withdrawing_exit',
      sql`${t.status}::text <> 'withdrawing' OR ${t.exitTo} IS NOT NULL`,
    ),
    ckOutboundWorkItemCompletion: check(
      'ck_outbound_work_items_completion',
      sql`${t.status} <> 'completed' OR ${t.completedAt} IS NOT NULL`,
    ),
    ckOutboundWorkItemPickerRelease: check(
      'ck_outbound_work_items_picker_release',
      sql`${t.pickerReleasedAt} IS NULL OR (${t.pickerClaimedAt} IS NOT NULL AND ${t.pickerReleasedAt} >= ${t.pickerClaimedAt})`,
    ),
    ckOutboundWorkItemPackerRelease: check(
      'ck_outbound_work_items_packer_release',
      sql`${t.packerReleasedAt} IS NULL OR (${t.packerClaimedAt} IS NOT NULL AND ${t.packerReleasedAt} >= ${t.packerClaimedAt})`,
    ),
  }),
);

export const pickingPlans = pgTable(
  'picking_plans',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    batchId: uuid('batch_id')
      .references(() => outboundBatches.id, { onDelete: 'restrict' })
      .notNull(),
    // Task 15 validates that this strategy belongs to the warehouse capability array.
    strategy: pickingStrategyEnum('strategy').notNull(),
    status: pickingPlanStatusEnum('status').notNull().default('draft'),
    version: integer('version').notNull().default(1),
    createdBy: uuid('created_by').notNull(),
    invalidatedAt: timestamp('invalidated_at', { withTimezone: true }),
    invalidationReason: text('invalidation_reason'),
    completedAt: timestamp('completed_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    uqPickingPlanVersion: unique('uq_picking_plans_batch_version').on(t.batchId, t.version),
    idxPickingPlanStatus: index('idx_picking_plans_batch_status').on(t.batchId, t.status),
    ckPickingPlanVersion: check('ck_picking_plans_version_positive', sql`${t.version} > 0`),
    ckPickingPlanInvalidation: check(
      'ck_picking_plans_invalidation',
      sql`${t.status} <> 'invalidated' OR (${t.invalidatedAt} IS NOT NULL AND ${t.invalidationReason} IS NOT NULL)`,
    ),
  }),
);

export const pickingPlanMembers = pgTable(
  'picking_plan_members',
  {
    planId: uuid('plan_id')
      .references(() => pickingPlans.id, { onDelete: 'restrict' })
      .notNull(),
    shipmentId: uuid('shipment_id')
      .references(() => shipments.id, { onDelete: 'restrict' })
      .notNull(),
    manifestVersion: integer('manifest_version').notNull(),
    reservationVersion: integer('reservation_version').notNull(),
    retiredAt: timestamp('retired_at', { withTimezone: true }),
    retireReason: text('retire_reason'),
    retiredByOperationId: uuid('retired_by_operation_id'),
    retiredByOperationType: shipmentOperationTypeEnum('retired_by_operation_type'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    pk: primaryKey(t.planId, t.shipmentId),
    idxPickingPlanMemberShipment: index('idx_picking_plan_members_shipment').on(t.shipmentId),
    idxActivePickingPlanMemberShipment: index('idx_picking_plan_members_active_shipment')
      .on(t.shipmentId)
      .where(sql`${t.retiredAt} IS NULL`),
    fkPickingPlanMemberRetirementOperation: foreignKey({
      name: 'fk_picking_plan_member_retirement_operation',
      columns: [t.retiredByOperationId, t.retiredByOperationType],
      foreignColumns: [shipmentOperations.id, shipmentOperations.type],
    }).onDelete('restrict'),
    ckPickingPlanMemberVersions: check(
      'ck_picking_plan_member_versions',
      sql`${t.manifestVersion} > 0 AND ${t.reservationVersion} > 0`,
    ),
    ckPickingPlanMemberRetirement: check(
      'ck_picking_plan_member_retirement',
      sql`(
        ${t.retiredAt} IS NULL
        AND ${t.retireReason} IS NULL
        AND ${t.retiredByOperationId} IS NULL
        AND ${t.retiredByOperationType} IS NULL
      ) OR (
        ${t.retiredAt} IS NOT NULL
        AND ${t.retireReason} IS NOT NULL
        AND length(btrim(${t.retireReason})) > 0
        AND ${t.retiredByOperationId} IS NOT NULL
        AND ${t.retiredByOperationType} IS NOT NULL
        AND ${t.retiredByOperationType} = 'short_pick'
        AND ${t.retiredAt} >= ${t.createdAt}
      )`,
    ),
  }),
);

export const pickingSourceAllocations = pgTable(
  'picking_source_allocations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    // ADR-0041 의 contract 단계(S1 스펙 `2026-09-29-outbound-live-allocation-design.md` §11 PR 2)에서 컬럼째 삭제한다.
    // 새 코드는 읽지도 쓰지도 않는다.
    planId: uuid('plan_id').references(() => pickingPlans.id, { onDelete: 'restrict' }),
    // ADR-0041 의 contract 단계(S1 스펙 §11 PR 2)에서 NOT NULL. 배정은 «이 박스가 이 배치에 있는 한 번의 기간»(작업 항목)에 매달린다.
    workItemId: uuid('work_item_id').references(() => outboundBatchWorkItems.id, { onDelete: 'restrict' }),
    shipmentLineId: uuid('shipment_line_id')
      .references(() => shipmentLines.id, { onDelete: 'restrict' })
      .notNull(),
    sourceLocationId: uuid('source_location_id')
      .references(() => locations.id, { onDelete: 'restrict' })
      .notNull(),
    qty: integer('qty').notNull(),
    sourceStockVersion: integer('source_stock_version').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    uqPickingSourceGrain: unique('uq_picking_source_allocations_grain').on(
      t.planId,
      t.shipmentLineId,
      t.sourceLocationId,
    ),
    uqPickingSourceWorkItemGrain: unique('uq_picking_source_allocations_work_item_grain').on(
      t.workItemId,
      t.shipmentLineId,
      t.sourceLocationId,
    ),
    idxPickingAllocationWorkItem: index('idx_picking_source_allocations_work_item').on(t.workItemId),
    idxPickingAllocationLine: index('idx_picking_source_allocations_line').on(t.shipmentLineId),
    // 반납·이탈로 0 이 된 행은 지우지 않는다 — 이력은 세션 이벤트가, 신원은 이 행이 들고 있다(스펙 §11).
    ckPickingAllocationQty: check('ck_picking_source_allocations_qty_nonnegative', sql`${t.qty} >= 0`),
    ckPickingAllocationStockVersion: check(
      'ck_picking_source_allocations_stock_version',
      sql`${t.sourceStockVersion} > 0`,
    ),
  }),
);

export const batchInventorySessions = pgTable(
  'batch_inventory_sessions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    batchId: uuid('batch_id')
      .references(() => outboundBatches.id, { onDelete: 'restrict' })
      .notNull(),
    status: batchInventorySessionStatusEnum('status').notNull().default('active'),
    version: integer('version').notNull().default(1),
    handedInQty: integer('handed_in_qty').notNull().default(0),
    handedBackQty: integer('handed_back_qty').notNull().default(0),
    settledQty: integer('settled_qty').notNull().default(0),
    returnedQty: integer('returned_qty').notNull().default(0),
    shortageQty: integer('shortage_qty').notNull().default(0),
    recoveryReason: text('recovery_reason'),
    startedAt: timestamp('started_at', { withTimezone: true }).notNull().defaultNow(),
    completedAt: timestamp('completed_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    uqActiveSessionPerBatch: uniqueIndex('uq_batch_inventory_sessions_active_batch')
      .on(t.batchId)
      .where(sql`${t.status} IN ('active', 'recovery_required')`),
    idxBatchInventorySessionStatus: index('idx_batch_inventory_sessions_status').on(t.status, t.startedAt),
    ckBatchInventorySessionVersion: check('ck_batch_inventory_sessions_version_positive', sql`${t.version} > 0`),
    ckBatchInventorySessionQuantities: check(
      'ck_batch_inventory_sessions_quantities',
      sql`${t.handedInQty} >= 0 AND ${t.handedBackQty} >= 0 AND ${t.settledQty} >= 0 AND ${t.returnedQty} >= 0 AND ${t.shortageQty} >= 0`,
    ),
    ckBatchInventorySessionSettlement: check(
      'ck_batch_inventory_sessions_settlement',
      sql`${t.settledQty} + ${t.returnedQty} + ${t.shortageQty} + ${t.handedBackQty} <= ${t.handedInQty}`,
    ),
    ckBatchInventorySessionRecovery: check(
      'ck_batch_inventory_sessions_recovery',
      sql`${t.status} <> 'recovery_required' OR ${t.recoveryReason} IS NOT NULL`,
    ),
  }),
);

export const batchInventorySessionBalances = pgTable(
  'batch_inventory_session_balances',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    sessionId: uuid('session_id')
      .references(() => batchInventorySessions.id, { onDelete: 'restrict' })
      .notNull(),
    skuId: uuid('sku_id')
      .references(() => skus.id, { onDelete: 'restrict' })
      .notNull(),
    sourceLocationId: uuid('source_location_id').references(() => locations.id, { onDelete: 'restrict' }),
    custodyType: batchInventoryCustodyTypeEnum('custody_type').notNull(),
    custodyRef: varchar('custody_ref', { length: 255 }),
    shipmentLineId: uuid('shipment_line_id').references(() => shipmentLines.id, { onDelete: 'restrict' }),
    qty: integer('qty').notNull().default(0),
    version: integer('version').notNull().default(1),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    uqBatchInventoryBalanceGrain: unique('uq_batch_inventory_session_balance_grain')
      .on(t.sessionId, t.skuId, t.sourceLocationId, t.custodyType, t.custodyRef, t.shipmentLineId)
      .nullsNotDistinct(),
    idxBatchInventoryBalanceSession: index('idx_batch_inventory_session_balances_session').on(
      t.sessionId,
      t.custodyType,
    ),
    idxBatchInventoryBalanceShipmentLine: index('idx_batch_inventory_session_balances_line').on(t.shipmentLineId),
    idxBatchInventoryBalanceReturnBin: index('idx_batch_inventory_session_balances_return_bin')
      .on(t.custodyRef)
      .where(sql`${t.custodyType} = 'RETURN_PENDING' AND ${t.qty} > 0`),
    ckBatchInventoryBalanceQty: check('ck_batch_inventory_session_balances_qty', sql`${t.qty} >= 0`),
    ckBatchInventoryBalanceVersion: check('ck_batch_inventory_session_balances_version', sql`${t.version} > 0`),
    ckBatchInventoryBalanceCustody: check(
      'ck_batch_inventory_session_balances_custody',
      sql`(
        (${t.custodyType} = 'AT_SOURCE' AND ${t.sourceLocationId} IS NOT NULL AND ${t.custodyRef} IS NULL AND ${t.shipmentLineId} IS NULL)
        OR (${t.custodyType} = 'BULK_CART' AND ${t.sourceLocationId} IS NOT NULL AND ${t.custodyRef} IS NOT NULL AND ${t.shipmentLineId} IS NULL)
        OR (${t.custodyType} IN ('WORKER', 'TOTE', 'SORTING', 'PACKING', 'PACKED') AND ${t.sourceLocationId} IS NOT NULL AND ${t.custodyRef} IS NOT NULL AND ${t.shipmentLineId} IS NOT NULL)
        OR (${t.custodyType} = 'RETURN_PENDING' AND ${t.sourceLocationId} IS NOT NULL AND ${t.custodyRef} IS NOT NULL AND ${t.shipmentLineId} IS NULL)
        OR (${t.custodyType} = 'SETTLED' AND ${t.sourceLocationId} IS NOT NULL AND ${t.custodyRef} IS NULL AND ${t.shipmentLineId} IS NOT NULL)
      )`,
    ),
  }),
);

export const batchInventorySessionEvents = pgTable(
  'batch_inventory_session_events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    sessionId: uuid('session_id')
      .references(() => batchInventorySessions.id, { onDelete: 'restrict' })
      .notNull(),
    idempotencyKey: varchar('idempotency_key', { length: 255 }).notNull(),
    eventType: varchar('event_type', { length: 64 }).notNull(),
    skuId: uuid('sku_id')
      .references(() => skus.id, { onDelete: 'restrict' })
      .notNull(),
    quantity: integer('quantity').notNull(),
    fromCustodyType: batchInventoryCustodyTypeEnum('from_custody_type'),
    fromCustodyRef: varchar('from_custody_ref', { length: 255 }),
    fromSourceLocationId: uuid('from_source_location_id').references(() => locations.id, { onDelete: 'restrict' }),
    fromShipmentLineId: uuid('from_shipment_line_id').references(() => shipmentLines.id, { onDelete: 'restrict' }),
    toCustodyType: batchInventoryCustodyTypeEnum('to_custody_type'),
    toCustodyRef: varchar('to_custody_ref', { length: 255 }),
    toSourceLocationId: uuid('to_source_location_id').references(() => locations.id, { onDelete: 'restrict' }),
    toShipmentLineId: uuid('to_shipment_line_id').references(() => shipmentLines.id, { onDelete: 'restrict' }),
    payload: jsonb('payload'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    uqBatchInventorySessionEventIdempotency: unique('uq_batch_inventory_session_event_idempotency').on(
      t.sessionId,
      t.idempotencyKey,
    ),
    idxBatchInventorySessionEventFromLocation: index('idx_batch_inventory_session_events_from_location').on(
      t.fromSourceLocationId,
    ),
    idxBatchInventorySessionEventToLocation: index('idx_batch_inventory_session_events_to_location').on(
      t.toSourceLocationId,
    ),
    idxBatchInventorySessionEventFromLine: index('idx_batch_inventory_session_events_from_line').on(
      t.fromShipmentLineId,
    ),
    idxBatchInventorySessionEventToLine: index('idx_batch_inventory_session_events_to_line').on(t.toShipmentLineId),
    ckBatchInventorySessionEventQty: check('ck_batch_inventory_session_events_qty_positive', sql`${t.quantity} > 0`),
    ckBatchInventorySessionEventSides: check(
      'ck_batch_inventory_session_events_sides',
      sql`${t.fromCustodyType} IS NOT NULL OR ${t.toCustodyType} IS NOT NULL`,
    ),
    ckBatchInventorySessionEventFromGrain: check(
      'ck_batch_inventory_session_events_from_grain',
      sql`(
        (${t.fromCustodyType} IS NULL AND ${t.fromSourceLocationId} IS NULL AND ${t.fromCustodyRef} IS NULL AND ${t.fromShipmentLineId} IS NULL)
        OR (${t.fromCustodyType} IS NOT NULL AND (
          (${t.fromCustodyType} = 'AT_SOURCE' AND ${t.fromSourceLocationId} IS NOT NULL AND ${t.fromCustodyRef} IS NULL AND ${t.fromShipmentLineId} IS NULL)
          OR (${t.fromCustodyType} = 'BULK_CART' AND ${t.fromSourceLocationId} IS NOT NULL AND ${t.fromCustodyRef} IS NOT NULL AND ${t.fromShipmentLineId} IS NULL)
          OR (${t.fromCustodyType} IN ('WORKER', 'TOTE', 'SORTING', 'PACKING', 'PACKED') AND ${t.fromSourceLocationId} IS NOT NULL AND ${t.fromCustodyRef} IS NOT NULL AND ${t.fromShipmentLineId} IS NOT NULL)
          OR (${t.fromCustodyType} = 'RETURN_PENDING' AND ${t.fromSourceLocationId} IS NOT NULL AND ${t.fromCustodyRef} IS NOT NULL AND ${t.fromShipmentLineId} IS NULL)
          OR (${t.fromCustodyType} = 'SETTLED' AND ${t.fromSourceLocationId} IS NOT NULL AND ${t.fromCustodyRef} IS NULL AND ${t.fromShipmentLineId} IS NOT NULL)
        ))
      )`,
    ),
    ckBatchInventorySessionEventToGrain: check(
      'ck_batch_inventory_session_events_to_grain',
      sql`(
        (${t.toCustodyType} IS NULL AND ${t.toSourceLocationId} IS NULL AND ${t.toCustodyRef} IS NULL AND ${t.toShipmentLineId} IS NULL)
        OR (${t.toCustodyType} IS NOT NULL AND (
          (${t.toCustodyType} = 'AT_SOURCE' AND ${t.toSourceLocationId} IS NOT NULL AND ${t.toCustodyRef} IS NULL AND ${t.toShipmentLineId} IS NULL)
          OR (${t.toCustodyType} = 'BULK_CART' AND ${t.toSourceLocationId} IS NOT NULL AND ${t.toCustodyRef} IS NOT NULL AND ${t.toShipmentLineId} IS NULL)
          OR (${t.toCustodyType} IN ('WORKER', 'TOTE', 'SORTING', 'PACKING', 'PACKED') AND ${t.toSourceLocationId} IS NOT NULL AND ${t.toCustodyRef} IS NOT NULL AND ${t.toShipmentLineId} IS NOT NULL)
          OR (${t.toCustodyType} = 'RETURN_PENDING' AND ${t.toSourceLocationId} IS NOT NULL AND ${t.toCustodyRef} IS NOT NULL AND ${t.toShipmentLineId} IS NULL)
          OR (${t.toCustodyType} = 'SETTLED' AND ${t.toSourceLocationId} IS NOT NULL AND ${t.toCustodyRef} IS NULL AND ${t.toShipmentLineId} IS NOT NULL)
        ))
      )`,
    ),
  }),
);

export const totes = pgTable(
  'totes',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    warehouseId: uuid('warehouse_id')
      .references(() => warehouses.id, { onDelete: 'restrict' })
      .notNull(),
    barcode: varchar('barcode', { length: 128 }).notNull(),
    status: toteStatusEnum('status').notNull().default('available'),
    version: integer('version').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    uqToteBarcode: unique('uq_totes_barcode').on(t.barcode),
    idxToteWarehouseStatus: index('idx_totes_warehouse_status').on(t.warehouseId, t.status),
    ckToteVersion: check('ck_totes_version_positive', sql`${t.version} > 0`),
  }),
);

/**
 * 되돌림 바구니(스펙 §8, S1 §6.3) — 이탈한 박스에서 뺀 물건을 원래 로케이션에 적치할 때까지 담는 상주 용기.
 * 토트(박스 하나에 전용 배정)와 합치지 않는다. 보관 행의 `custody_ref` 가 이 바코드다(FK 아님 — 보관은 문자열 ref 를 쓴다).
 */
export const returnBins = pgTable(
  'return_bins',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    warehouseId: uuid('warehouse_id')
      .references(() => warehouses.id, { onDelete: 'restrict' })
      .notNull(),
    barcode: varchar('barcode', { length: 128 }).notNull(),
    registeredBy: uuid('registered_by').notNull(),
    retiredAt: timestamp('retired_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    uqReturnBinBarcode: unique('uq_return_bins_barcode').on(t.barcode),
    idxReturnBinWarehouse: index('idx_return_bins_warehouse').on(t.warehouseId),
    ckReturnBinBarcodePrefix: check('ck_return_bins_barcode_prefix', sql`${t.barcode} LIKE 'RB-%'`),
  }),
);

export const shipmentToteAssignments = pgTable(
  'shipment_tote_assignments',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    shipmentId: uuid('shipment_id')
      .references(() => shipments.id, { onDelete: 'restrict' })
      .notNull(),
    toteId: uuid('tote_id')
      .references(() => totes.id, { onDelete: 'restrict' })
      .notNull(),
    assignedBy: uuid('assigned_by').notNull(),
    assignedAt: timestamp('assigned_at', { withTimezone: true }).notNull().defaultNow(),
    releasedAt: timestamp('released_at', { withTimezone: true }),
  },
  (t) => ({
    uqActiveToteAssignment: uniqueIndex('uq_shipment_tote_assignments_active_tote')
      .on(t.toteId)
      .where(sql`${t.releasedAt} IS NULL`),
    uqActiveShipmentToteAssignment: uniqueIndex('uq_shipment_tote_assignments_active_pair')
      .on(t.shipmentId, t.toteId)
      .where(sql`${t.releasedAt} IS NULL`),
    idxShipmentToteAssignmentShipment: index('idx_shipment_tote_assignments_shipment').on(t.shipmentId),
    ckShipmentToteRelease: check(
      'ck_shipment_tote_assignments_release',
      sql`${t.releasedAt} IS NULL OR ${t.releasedAt} >= ${t.assignedAt}`,
    ),
  }),
);

export const dispatchAttempts = pgTable(
  'dispatch_attempts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    shipmentId: uuid('shipment_id')
      .references(() => shipments.id, { onDelete: 'restrict' })
      .notNull(),
    attemptNo: integer('attempt_no').notNull(),
    status: dispatchAttemptStatusEnum('status').notNull().default('pending'),
    // 창고 발송은 재고 원장을 쓰고, 입점사 발송(K3)은 원장이 없다 — CHECK 가 다른 테이블을 못 보므로 시도 행에 종류를 둔다.
    kind: varchar('kind', { length: 16 }).$type<'warehouse' | 'supplier'>().notNull().default('warehouse'),
    idempotencyKey: varchar('idempotency_key', { length: 255 }).notNull(),
    // waybill 모듈 컷오버(플랜3): 구 invoice_id 를 대체. Task 12에서 invoice_id 컬럼 드롭 완료.
    waybillId: uuid('waybill_id').references(() => waybills.id, { onDelete: 'restrict' }),
    stockJournalId: uuid('stock_journal_id').references(() => stockJournals.id, { onDelete: 'restrict' }),
    reversalJournalId: uuid('reversal_journal_id').references(() => stockJournals.id, { onDelete: 'restrict' }),
    dispatchedAt: timestamp('dispatched_at', { withTimezone: true }),
    carrierAcceptedAt: timestamp('carrier_accepted_at', { withTimezone: true }),
    recalledAt: timestamp('recalled_at', { withTimezone: true }),
    recoveryCode: varchar('recovery_code', { length: 128 }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    uqDispatchAttemptNo: unique('uq_dispatch_attempts_shipment_attempt').on(t.shipmentId, t.attemptNo),
    uqDispatchAttemptIdempotency: unique('uq_dispatch_attempts_idempotency').on(t.idempotencyKey),
    uqDispatchAttemptJournal: uniqueIndex('uq_dispatch_attempts_stock_journal')
      .on(t.stockJournalId)
      .where(sql`${t.stockJournalId} IS NOT NULL`),
    uqDispatchAttemptReversalJournal: uniqueIndex('uq_dispatch_attempts_reversal_journal')
      .on(t.reversalJournalId)
      .where(sql`${t.reversalJournalId} IS NOT NULL`),
    idxDispatchAttemptShipmentStatus: index('idx_dispatch_attempts_shipment_status').on(t.shipmentId, t.status),
    ckDispatchAttemptNo: check('ck_dispatch_attempts_attempt_no_positive', sql`${t.attemptNo} > 0`),
    ckDispatchAttemptDispatched: check(
      'ck_dispatch_attempts_dispatched_at',
      sql`${t.status} NOT IN ('dispatched', 'recalled') OR (${t.dispatchedAt} IS NOT NULL AND (${t.kind} = 'supplier' OR ${t.stockJournalId} IS NOT NULL))`,
    ),
    ckDispatchAttemptRecalled: check(
      'ck_dispatch_attempts_recalled_at',
      sql`${t.status} <> 'recalled' OR (${t.recalledAt} IS NOT NULL AND (${t.kind} = 'supplier' OR ${t.reversalJournalId} IS NOT NULL))`,
    ),
    ckDispatchAttemptDistinctJournals: check(
      'ck_dispatch_attempts_distinct_journals',
      sql`${t.stockJournalId} IS NULL OR ${t.reversalJournalId} IS NULL OR ${t.stockJournalId} <> ${t.reversalJournalId}`,
    ),
    ckDispatchAttemptRecallChronology: check(
      'ck_dispatch_attempts_recall_chronology',
      sql`${t.status} <> 'recalled' OR ${t.recalledAt} >= ${t.dispatchedAt}`,
    ),
    ckDispatchAttemptRecallCarrier: check(
      'ck_dispatch_attempts_recall_carrier',
      sql`${t.status} <> 'recalled' OR ${t.carrierAcceptedAt} IS NULL`,
    ),
    ckDispatchAttemptCarrierAcceptance: check(
      'ck_dispatch_attempts_carrier_acceptance',
      sql`${t.carrierAcceptedAt} IS NULL OR (${t.dispatchedAt} IS NOT NULL AND ${t.carrierAcceptedAt} >= ${t.dispatchedAt})`,
    ),
    ckDispatchAttemptKind: check('ck_dispatch_attempts_kind', sql`${t.kind} IN ('warehouse', 'supplier')`),
    ckDispatchAttemptSupplierNoJournal: check(
      'ck_dispatch_attempts_supplier_no_journal',
      sql`${t.kind} <> 'supplier' OR (${t.stockJournalId} IS NULL AND ${t.reversalJournalId} IS NULL)`,
    ),
    ckDispatchAttemptRecovery: check(
      'ck_dispatch_attempts_recovery_code',
      sql`${t.status} <> 'recovery_required' OR ${t.recoveryCode} IS NOT NULL`,
    ),
  }),
);

/** 출고 시도마다 택배사에 마지막으로 물은 결과 한 줄. 배송 이력(shipment_tracking)과 달리 «아직 스캔이 없음»·«묻지 못함»도 남는다. */
export const carrierTrackingChecks = pgTable(
  'carrier_tracking_checks',
  {
    dispatchAttemptId: uuid('dispatch_attempt_id')
      .primaryKey()
      .references(() => dispatchAttempts.id, { onDelete: 'cascade' }),
    /** 마지막으로 물은 시각 */
    attemptedAt: timestamp('attempted_at', { withTimezone: true }).notNull(),
    outcome: varchar('outcome', { length: 16 }).$type<'scans' | 'no_scan' | 'rejected' | 'unknown'>().notNull(),
    errorCode: varchar('error_code', { length: 64 }),
    /** 택배사가 답을 준 마지막 시각 — 묻지 못한 주기에는 그대로다 */
    answeredAt: timestamp('answered_at', { withTimezone: true }),
    scanCode: varchar('scan_code', { length: 16 }),
    scanStatus: varchar('scan_status', { length: 16 }),
    scanAt: timestamp('scan_at', { withTimezone: true }),
    scanLocation: varchar('scan_location', { length: 255 }),
    scanReason: varchar('scan_reason', { length: 255 }),
    /** 택배사가 상자를 받은 것으로 보이는 첫 스캔 */
    acceptedScanAt: timestamp('accepted_scan_at', { withTimezone: true }),
  },
  (t) => ({
    idxAccepted: index('idx_carrier_tracking_checks_accepted')
      .on(t.acceptedScanAt)
      .where(sql`${t.acceptedScanAt} IS NOT NULL`),
  }),
);

/** 택배사 확인이 필요한 송장을 사람이 확인한 기록. 지우지 않는다 — 다음 사람이 이어받는 이력이다. */
export const carrierTrackingConfirmations = pgTable(
  'carrier_tracking_confirmations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    dispatchAttemptId: uuid('dispatch_attempt_id')
      .notNull()
      .references(() => dispatchAttempts.id, { onDelete: 'cascade' }),
    kind: varchar('kind', { length: 32 }).notNull(),
    /** 확인할 때의 마지막 스캔. 새 스캔이 오면 이 기록은 지난 일이다. */
    scanKey: varchar('scan_key', { length: 64 }).notNull(),
    outcome: varchar('outcome', { length: 16 }).$type<'wait' | 'closed'>().notNull(),
    resumeAt: timestamp('resume_at', { withTimezone: true }),
    note: varchar('note', { length: 500 }).notNull(),
    actorId: varchar('actor_id', { length: 255 }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
  },
  (t) => ({
    idxAttempt: index('idx_carrier_tracking_confirmations_attempt').on(t.dispatchAttemptId, t.createdAt),
    ckResume: check(
      'ck_carrier_tracking_confirmations_resume',
      sql`(${t.outcome} = 'wait' AND ${t.resumeAt} IS NOT NULL) OR (${t.outcome} = 'closed' AND ${t.resumeAt} IS NULL)`,
    ),
  }),
);

/**
 * 위탁(수동 3PL) 업체에 송장번호를 알렸다는 기록. 지우지 않는다 — 번호가 바뀌어도 «옛 번호를 알렸다»는 사실이
 * 정정 판정의 근거라서, 출고 시도가 지워지려 하면 막는다(restrict).
 */
export const consignmentWaybillHandovers = pgTable(
  'consignment_waybill_handovers',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    dispatchAttemptId: uuid('dispatch_attempt_id')
      .notNull()
      .references(() => dispatchAttempts.id, { onDelete: 'restrict' }),
    shipmentId: uuid('shipment_id')
      .notNull()
      .references(() => shipments.id, { onDelete: 'restrict' }),
    /** 알릴 때의 송장번호. 출고 시도의 송장이 나중에 바뀌어도 알린 번호는 이것이다. */
    trackingNo: varchar('tracking_no', { length: 64 }).notNull(),
    handedOverAt: timestamp('handed_over_at', { withTimezone: true }).notNull(),
    recordedBy: varchar('recorded_by', { length: 255 }).notNull(),
    /**
     * 업체에 알린 수단. 기본값은 이 칸이 생기기 전 기록을 채우는 데만 쓴다 — 새 기록은 언제나 고른 값을 넣는다.
     */
    method: varchar('method', { length: 16 }).$type<ConsignmentHandoverMethod>().notNull().default('other'),
    /** handover = 번호를 알림, revoke = 알렸던 번호가 지금은 무효라고 알림 */
    kind: varchar('kind', { length: 16 }).$type<ConsignmentHandoverKind>().notNull().default('handover'),
    /** 한 번에 남긴 묶음 — 같은 키 재전송을 판정한 명령 */
    commandRequestId: uuid('command_request_id')
      .notNull()
      .references(() => fulfillmentCommandRequests.id, { onDelete: 'restrict' }),
  },
  (t) => ({
    idxShipment: index('idx_consignment_waybill_handovers_shipment').on(t.shipmentId, t.handedOverAt, t.id),
    idxAttempt: index('idx_consignment_waybill_handovers_attempt').on(t.dispatchAttemptId),
    idxCommand: index('idx_consignment_waybill_handovers_command').on(t.commandRequestId),
    ckMethod: check(
      'ck_consignment_waybill_handovers_method',
      sql`${t.method} IN ('excel','messenger','email','phone','other')`,
    ),
    ckKind: check('ck_consignment_waybill_handovers_kind', sql`${t.kind} IN ('handover','revoke')`),
  }),
);

/** 알릴 때 상자에 든 판매주문. 같은 주문을 다른 상자 번호로 알린 기록을 찾는 데 쓴다. */
export const consignmentWaybillHandoverOrders = pgTable(
  'consignment_waybill_handover_orders',
  {
    handoverId: uuid('handover_id')
      .notNull()
      .references(() => consignmentWaybillHandovers.id, { onDelete: 'cascade' }),
    salesOrderId: uuid('sales_order_id')
      .notNull()
      .references(() => salesOrders.id, { onDelete: 'restrict' }),
  },
  (t) => ({
    pk: primaryKey({ columns: [t.handoverId, t.salesOrderId] }),
    idxSalesOrder: index('idx_consignment_waybill_handover_orders_sales_order').on(t.salesOrderId),
  }),
);

export const dispatchAttemptSources = pgTable(
  'dispatch_attempt_sources',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    dispatchAttemptId: uuid('dispatch_attempt_id')
      .references(() => dispatchAttempts.id, { onDelete: 'restrict' })
      .notNull(),
    shipmentLineId: uuid('shipment_line_id')
      .references(() => shipmentLines.id, { onDelete: 'restrict' })
      .notNull(),
    sourceLocationId: uuid('source_location_id')
      .references(() => locations.id, { onDelete: 'restrict' })
      .notNull(),
    qty: integer('qty').notNull(),
    stockEventId: uuid('stock_event_id').references(() => stockEvents.id, { onDelete: 'restrict' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    uqDispatchAttemptSource: unique('uq_dispatch_attempt_sources_grain').on(
      t.dispatchAttemptId,
      t.shipmentLineId,
      t.sourceLocationId,
    ),
    uqDispatchAttemptStockEvent: uniqueIndex('uq_dispatch_attempt_sources_stock_event')
      .on(t.stockEventId)
      .where(sql`${t.stockEventId} IS NOT NULL`),
    idxDispatchAttemptSourceLine: index('idx_dispatch_attempt_sources_line').on(t.shipmentLineId),
    ckDispatchAttemptSourceQty: check('ck_dispatch_attempt_sources_qty_positive', sql`${t.qty} > 0`),
  }),
);

/*───────────────────────────
 * TABLES ONLY SCHEMA (for TypedDatabase)
 *──────────────────────────*/
export const wmsTables = {
  printOrders,
  printProductSpecs,
  printTemplateProducts,
  suppliers,
  supplierCategories,
  supplierCategoryMappings,
  holders,
  skus,
  skuSuppliers,
  skuBarcodes,
  skuShelfPositions,
  skuShelfChanges,
  sellmateItemPairs,
  sellmateReconcileRuns,
  sellmateReconcileItems,
  sellmateReconcileStates,
  sellmateHandedOverOrders,
  skuReferencePhotos,
  sku3dModels,
  sku3dWorkshops,
  sku3dWorkshopJobs,
  sku3dWorkshopEvents,
  sku3dWorkshopRevisions,
  sku3dWorkers,
  skuFieldCaptures,
  skuFieldCaptureEvents,
  skuImages,
  categories,
  skuCategories,
  skuManagers,
  skuLocationMovements,
  skuGroups,
  deliveryProfiles,
  warehouses,
  locationColumns,
  locationRacks,
  locations,
  stockJournals,
  stockEvents,
  stockEventDetails,
  stockEventNotes,
  stockEventEdits,
  stockLedgers,
  productMatchings,
  productVariantSkuLinks,
  productSellableQuantityProjections,
  manualOrderVendorCategories,
  manualOrderVendors,
  manualOrderProductMatches,
  manualOrderInputBatches,
  salesOrders,
  salesOrderLines,
  salesOrderLineCompositions,
  customerReturns,
  customerReturnLines,
  customerReturnPickups,
  customerReturnItems,
  customerReturnArrivals,
  orderEvents,
  businessLinks,
  salesOrderAmendments,
  orderProgress,
  orderReconcileState,
  salesOrderRefundWaits,
  shipmentReconcileState,
  salesOrderCancellations,
  salesOrderCancellationLines,
  salesOrderLineStateMarks,
  deliveryMessagePhrases,
  salesOrderExports,
  mergeGroups,
  stockReservations,
  fulfillmentOrders,
  directShipCancelNotices,
  fulfillmentOrderCreationBacklogs,
  supplierHandoffs,
  shipments,
  shipmentLines,
  shipmentTracking,
  supplierDeliveryConfirmations,
  salesVariantPolicies,
  settings,
  holidays,
  purchaseOrders,
  purchaseOrderLines,
  purchaseOrderReceiptLines,
  purchaseOrderInspections,
  purchaseOrderInspectionDiscrepancies,
  purchaseOrderCart,
  inboundReceipts,
  inboundReceiptLines,
  inboundShipments,
  inboundShipmentBoxes,
  inboundShipmentLines,
  inboundShipmentLineBoxes,
  inboundShipmentBoxCounts,
  inboundWorkLogs,
  movementJobs,
  movementJobLines,
  movementWorkLogs,
  transferOrders,
  transferOrderLines,
  transferOrderReceipts,
  transferOrderReceiptLines,
  auditLogs,
  inventoryIdempotencyRequests,

  // Stocktaking
  stocktakingSessions,
  stocktakingLines,
  stocktakingAdjustments,

  // FOI 기반 확장 스키마
  productSkuMappings,
  productSkuMappingItems,
  fulfillmentOrderItems,
  inspectionIssues,
  outboundBatches,
  waybills,
  waybillLabelPrints,
  waybillPrintRequests,
  sellmateWaybillUploads,
  sellmateWaybills,
  sellmateWaybillItems,
  sellmateWaybillCorrections,
  demoCarrierShipments,

  // Outbound V2 expand model
  fulfillmentCommandRequests,
  outboundScanRejections,
  deviceUnresolvedOperations,
  deviceReportMarks,
  abandonedOperationKeys,
  carrierTrackingChecks,
  carrierTrackingConfirmations,
  consignmentWaybillHandovers,
  consignmentWaybillHandoverOrders,
  shipmentOperations,
  shipmentOperationMembers,
  allocationTierChanges,
  allocationTierChangeItems,
  allocationTierChangeEffects,
  outboundBatchWorkItems,
  pickingPlans,
  pickingPlanMembers,
  pickingSourceAllocations,
  batchInventorySessions,
  batchInventorySessionBalances,
  batchInventorySessionEvents,
  totes,
  returnBins,
  shipmentToteAssignments,
  dispatchAttempts,
  dispatchAttemptSources,

  // 재고 보충 통계 층 (#743 A)
  replenishmentSettings,
  skuDemandDaily,
  skuDemandProfiles,
  supplierLeadTimeProfiles,
  routeLeadTimeProfiles,

  // 재고 보충 규칙 층 (#743 B)
  replenishmentGradeRules,
  replenishmentSupplierRules,
  replenishmentRouteRules,
  replenishmentSkuOverrides,
} as const;

/*───────────────────────────
 * VIEWS ONLY SCHEMA
 *──────────────────────────*/
export const wmsViews = {
  stockSummary,
} as const;

/*───────────────────────────
 * RELATIONS
 *──────────────────────────*/

import { relations } from 'drizzle-orm';
import { TxFor } from '@app/db';

export const holdersRelations = relations(holders, ({ many }) => ({
  skus: many(skus),
  fulfillmentOrders: many(fulfillmentOrders),
}));

export const suppliersRelations = relations(suppliers, ({ many }) => ({
  purchaseOrders: many(purchaseOrders),
  skuSuppliers: many(skuSuppliers),
  supplierCategoryMappings: many(supplierCategoryMappings),
  skusAsLogisticsPartner: many(skus, {
    relationName: 'logisticsPartner',
  }),
}));

export const supplierCategoriesRelations = relations(supplierCategories, ({ many }) => ({
  supplierCategoryMappings: many(supplierCategoryMappings),
}));

export const supplierCategoryMappingsRelations = relations(supplierCategoryMappings, ({ one }) => ({
  supplier: one(suppliers, {
    fields: [supplierCategoryMappings.supplierId],
    references: [suppliers.id],
  }),
  category: one(supplierCategories, {
    fields: [supplierCategoryMappings.categoryId],
    references: [supplierCategories.id],
  }),
}));

export const categoriesRelations = relations(categories, ({ many }) => ({
  skuCategories: many(skuCategories),
}));

export const deliveryProfilesRelations = relations(deliveryProfiles, ({ many }) => ({
  skus: many(skus),
  shipments: many(shipments),
}));

// SKU Relations (핵심)
export const skusRelations = relations(skus, ({ one, many }) => ({
  holder: one(holders, {
    fields: [skus.holderId],
    references: [holders.id],
  }),
  deliveryProfile: one(deliveryProfiles, {
    fields: [skus.deliveryProfileId],
    references: [deliveryProfiles.id],
  }),
  // Many-to-many relations
  skuSuppliers: many(skuSuppliers),
  skuCategories: many(skuCategories),
  skuBarcodes: many(skuBarcodes),
  images: many(skuImages),
  // Phase 2 Step 4: New relations
  managers: one(skuManagers),
  locationMovements: many(skuLocationMovements),
  group: one(skuGroups, {
    fields: [skus.groupId],
    references: [skuGroups.id],
  }),
  // Location references
  primaryLocation: one(locations, {
    fields: [skus.primaryLocationId],
    references: [locations.id],
    relationName: 'primaryLocation',
  }),
  secondaryLocation: one(locations, {
    fields: [skus.secondaryLocationId],
    references: [locations.id],
    relationName: 'secondaryLocation',
  }),
  logisticsPartner: one(suppliers, {
    fields: [skus.logisticsPartnerId],
    references: [suppliers.id],
    relationName: 'logisticsPartner',
  }),
  // Stock relations
  stockEvents: many(stockEvents),
  stockLedgers: many(stockLedgers),
  stockReservations: many(stockReservations),
  // Order relations
  fulfillmentOrderItems: many(fulfillmentOrderItems),
  // Purchase/Inbound relations
  purchaseOrderLines: many(purchaseOrderLines),
  purchaseOrderCart: many(purchaseOrderCart),
  inboundReceiptLines: many(inboundReceiptLines),
  // Movement relations
  movementJobLines: many(movementJobLines),
  // Matching relations
  productVariantSkuLinks: many(productVariantSkuLinks),
  // Mapping relations
  productSkuMappingItems: many(productSkuMappingItems),
}));

export const skuSuppliersRelations = relations(skuSuppliers, ({ one }) => ({
  sku: one(skus, {
    fields: [skuSuppliers.skuId],
    references: [skus.id],
  }),
  supplier: one(suppliers, {
    fields: [skuSuppliers.supplierId],
    references: [suppliers.id],
  }),
}));

export const skuCategoriesRelations = relations(skuCategories, ({ one }) => ({
  sku: one(skus, {
    fields: [skuCategories.skuId],
    references: [skus.id],
  }),
  category: one(categories, {
    fields: [skuCategories.categoryId],
    references: [categories.id],
  }),
}));

export const skuBarcodesRelations = relations(skuBarcodes, ({ one }) => ({
  sku: one(skus, {
    fields: [skuBarcodes.skuId],
    references: [skus.id],
  }),
}));

export const skuImagesRelations = relations(skuImages, ({ one }) => ({
  sku: one(skus, {
    fields: [skuImages.skuId],
    references: [skus.id],
  }),
}));

// ===== Phase 2 Step 4: New Table Relations =====

export const skuGroupsRelations = relations(skuGroups, ({ many }) => ({
  skus: many(skus),
}));

export const skuManagersRelations = relations(skuManagers, ({ one }) => ({
  sku: one(skus, {
    fields: [skuManagers.skuId],
    references: [skus.id],
  }),
}));

export const skuLocationMovementsRelations = relations(skuLocationMovements, ({ one }) => ({
  sku: one(skus, {
    fields: [skuLocationMovements.skuId],
    references: [skus.id],
  }),
  fromLocation: one(locations, {
    fields: [skuLocationMovements.fromLocationId],
    references: [locations.id],
    relationName: 'movementFrom',
  }),
  toLocation: one(locations, {
    fields: [skuLocationMovements.toLocationId],
    references: [locations.id],
    relationName: 'movementTo',
  }),
}));

// Warehouse & Location Relations
export const warehousesRelations = relations(warehouses, ({ many }) => ({
  locationColumns: many(locationColumns),
  locations: many(locations),
  stockEvents: many(stockEvents),
  stockLedgers: many(stockLedgers),
  stockReservations: many(stockReservations),
  fulfillmentOrders: many(fulfillmentOrders),
  outboundBatches: many(outboundBatches),
  movementJobs: many(movementJobs),
  inboundReceipts: many(inboundReceipts),
  purchaseOrdersAsSource: many(purchaseOrders, {
    relationName: 'sourceWarehouse',
  }),
  purchaseOrdersAsDestination: many(purchaseOrders, {
    relationName: 'destinationWarehouse',
  }),
  productSkuMappings: many(productSkuMappings),
  settings: many(settings),
  shipments: many(shipments),
  totes: many(totes),
}));

export const locationColumnsRelations = relations(locationColumns, ({ one, many }) => ({
  warehouse: one(warehouses, {
    fields: [locationColumns.warehouseId],
    references: [warehouses.id],
  }),
  locationRacks: many(locationRacks),
}));

export const locationRacksRelations = relations(locationRacks, ({ one, many }) => ({
  column: one(locationColumns, {
    fields: [locationRacks.columnId],
    references: [locationColumns.id],
  }),
  locations: many(locations),
}));

export const locationsRelations = relations(locations, ({ one, many }) => ({
  warehouse: one(warehouses, {
    fields: [locations.warehouseId],
    references: [warehouses.id],
  }),
  rack: one(locationRacks, {
    fields: [locations.rackId],
    references: [locationRacks.id],
  }),
  stockEvents: many(stockEvents),
  stockLedgers: many(stockLedgers),
  inboundReceipts: many(inboundReceipts),
  inboundReceiptLines: many(inboundReceiptLines),
  movementJobLines: many(movementJobLines),
  skusPrimary: many(skus, {
    relationName: 'primaryLocation',
  }),
  skusSecondary: many(skus, {
    relationName: 'secondaryLocation',
  }),
  skuMovementsFrom: many(skuLocationMovements, {
    relationName: 'movementFrom',
  }),
  skuMovementsTo: many(skuLocationMovements, {
    relationName: 'movementTo',
  }),
  pickingSourceAllocations: many(pickingSourceAllocations),
  batchInventorySessionBalances: many(batchInventorySessionBalances),
  batchInventorySessionEventsFrom: many(batchInventorySessionEvents, { relationName: 'sessionEventFromSource' }),
  batchInventorySessionEventsTo: many(batchInventorySessionEvents, { relationName: 'sessionEventToSource' }),
  dispatchAttemptSources: many(dispatchAttemptSources),
}));

// Stock Relations
export const stockJournalsRelations = relations(stockJournals, ({ many }) => ({
  stockEvents: many(stockEvents),
  movementJobs: many(movementJobs),
  inboundReceipts: many(inboundReceipts),
  dispatchAttempts: many(dispatchAttempts, { relationName: 'dispatchJournal' }),
  dispatchAttemptReversals: many(dispatchAttempts, { relationName: 'reversalJournal' }),
}));

export const stockEventsRelations = relations(stockEvents, ({ one }) => ({
  journal: one(stockJournals, {
    fields: [stockEvents.journalId],
    references: [stockJournals.id],
  }),
  sku: one(skus, {
    fields: [stockEvents.skuId],
    references: [skus.id],
  }),
  fromWarehouse: one(warehouses, {
    fields: [stockEvents.fromWarehouseId],
    references: [warehouses.id],
  }),
  toWarehouse: one(warehouses, {
    fields: [stockEvents.toWarehouseId],
    references: [warehouses.id],
  }),
  fromLocation: one(locations, {
    fields: [stockEvents.fromLocationId],
    references: [locations.id],
  }),
  toLocation: one(locations, {
    fields: [stockEvents.toLocationId],
    references: [locations.id],
  }),
  dispatchAttemptSource: one(dispatchAttemptSources),
}));

export const stockLedgersRelations = relations(stockLedgers, ({ one }) => ({
  sku: one(skus, {
    fields: [stockLedgers.skuId],
    references: [skus.id],
  }),
  warehouse: one(warehouses, {
    fields: [stockLedgers.warehouseId],
    references: [warehouses.id],
  }),
  location: one(locations, {
    fields: [stockLedgers.locationId],
    references: [locations.id],
  }),
}));

export const stockReservationsRelations = relations(stockReservations, ({ one }) => ({
  sku: one(skus, {
    fields: [stockReservations.skuId],
    references: [skus.id],
  }),
  warehouse: one(warehouses, {
    fields: [stockReservations.warehouseId],
    references: [warehouses.id],
  }),
  shipmentLine: one(shipmentLines, {
    fields: [stockReservations.shipmentLineId],
    references: [shipmentLines.id],
  }),
}));

// Product Matching Relations
export const productMatchingsRelations = relations(productMatchings, ({ one, many }) => ({
  productVariantSkuLinks: many(productVariantSkuLinks),
}));

export const productVariantSkuLinksRelations = relations(productVariantSkuLinks, ({ one }) => ({
  productMatching: one(productMatchings, {
    fields: [productVariantSkuLinks.productMatchingId],
    references: [productMatchings.id],
  }),
  sku: one(skus, {
    fields: [productVariantSkuLinks.skuId],
    references: [skus.id],
  }),
}));

// Sales Order Relations
export const salesOrdersRelations = relations(salesOrders, ({ one, many }) => ({
  lines: many(salesOrderLines),
  fulfillmentOrder: one(fulfillmentOrders),
  // V1 compatibility relation; remove when all readers use the one-to-one relation above (Task 25).
  fulfillmentOrders: many(fulfillmentOrders),
  fulfillmentOrderCreationBacklogs: many(fulfillmentOrderCreationBacklogs),
  orderEvents: many(orderEvents),
  cancellations: many(salesOrderCancellations),
}));

export const salesOrderLinesRelations = relations(salesOrderLines, ({ one }) => ({
  salesOrder: one(salesOrders, {
    fields: [salesOrderLines.salesOrderId],
    references: [salesOrders.id],
  }),
}));

export const orderEventsRelations = relations(orderEvents, ({ one }) => ({
  order: one(salesOrders, {
    fields: [orderEvents.orderId],
    references: [salesOrders.id],
  }),
}));

export const salesOrderCancellationsRelations = relations(salesOrderCancellations, ({ one }) => ({
  salesOrder: one(salesOrders, {
    fields: [salesOrderCancellations.salesOrderId],
    references: [salesOrders.id],
  }),
}));

// Fulfillment Order Relations
export const fulfillmentOrdersRelations = relations(fulfillmentOrders, ({ one, many }) => ({
  salesOrder: one(salesOrders, {
    fields: [fulfillmentOrders.salesOrderId],
    references: [salesOrders.id],
  }),
  warehouse: one(warehouses, {
    fields: [fulfillmentOrders.warehouseId],
    references: [warehouses.id],
  }),
  owner: one(holders, {
    fields: [fulfillmentOrders.ownerId],
    references: [holders.id],
  }),
  items: many(fulfillmentOrderItems),
  creationBacklogs: many(fulfillmentOrderCreationBacklogs),
  shipments: many(shipments),
}));

export const fulfillmentOrderCreationBacklogsRelations = relations(fulfillmentOrderCreationBacklogs, ({ one }) => ({
  salesOrder: one(salesOrders, {
    fields: [fulfillmentOrderCreationBacklogs.salesOrderId],
    references: [salesOrders.id],
  }),
  fulfillmentOrder: one(fulfillmentOrders, {
    fields: [fulfillmentOrderCreationBacklogs.fulfillmentOrderId],
    references: [fulfillmentOrders.id],
  }),
}));

export const fulfillmentOrderItemsRelations = relations(fulfillmentOrderItems, ({ one, many }) => ({
  fulfillmentOrder: one(fulfillmentOrders, {
    fields: [fulfillmentOrderItems.fulfillmentOrderId],
    references: [fulfillmentOrders.id],
  }),
  sku: one(skus, {
    fields: [fulfillmentOrderItems.skuId],
    references: [skus.id],
  }),
  shipmentLines: many(shipmentLines),
}));

export const outboundBatchesRelations = relations(outboundBatches, ({ one, many }) => ({
  warehouse: one(warehouses, {
    fields: [outboundBatches.warehouseId],
    references: [warehouses.id],
  }),
  workItems: many(outboundBatchWorkItems),
  pickingPlans: many(pickingPlans),
  inventorySessions: many(batchInventorySessions),
}));

// Shipment Relations
export const shipmentsRelations = relations(shipments, ({ one, many }) => ({
  fulfillmentOrder: one(fulfillmentOrders, {
    fields: [shipments.openedForFulfillmentOrderId],
    references: [fulfillmentOrders.id],
  }),
  warehouse: one(warehouses, {
    fields: [shipments.warehouseId],
    references: [warehouses.id],
  }),
  shippingProfile: one(deliveryProfiles, {
    fields: [shipments.shippingProfileId],
    references: [deliveryProfiles.id],
  }),
  lines: many(shipmentLines),
  shipmentTracking: many(shipmentTracking),
  operationMembers: many(shipmentOperationMembers),
  workItems: many(outboundBatchWorkItems),
  pickingPlanMembers: many(pickingPlanMembers),
  toteAssignments: many(shipmentToteAssignments),
  dispatchAttempts: many(dispatchAttempts),
}));

export const shipmentLinesRelations = relations(shipmentLines, ({ one, many }) => ({
  shipment: one(shipments, {
    fields: [shipmentLines.shipmentId],
    references: [shipments.id],
  }),
  fulfillmentOrderItem: one(fulfillmentOrderItems, {
    fields: [shipmentLines.fulfillmentOrderItemId],
    references: [fulfillmentOrderItems.id],
  }),
  sku: one(skus, {
    fields: [shipmentLines.skuId],
    references: [skus.id],
  }),
  createdFromLine: one(shipmentLines, {
    fields: [shipmentLines.createdFromLineId],
    references: [shipmentLines.id],
    relationName: 'shipmentLineLineage',
  }),
  splitLines: many(shipmentLines, { relationName: 'shipmentLineLineage' }),
  reservations: many(stockReservations),
  pickingAllocations: many(pickingSourceAllocations),
  sessionBalances: many(batchInventorySessionBalances),
  sessionEventsFrom: many(batchInventorySessionEvents, { relationName: 'sessionEventFromLine' }),
  sessionEventsTo: many(batchInventorySessionEvents, { relationName: 'sessionEventToLine' }),
  dispatchSources: many(dispatchAttemptSources),
}));

export const shipmentTrackingRelations = relations(shipmentTracking, ({ one }) => ({
  shipment: one(shipments, {
    fields: [shipmentTracking.shipmentId],
    references: [shipments.id],
  }),
  dispatchAttempt: one(dispatchAttempts, {
    fields: [shipmentTracking.dispatchAttemptId],
    references: [dispatchAttempts.id],
  }),
}));

export const fulfillmentCommandRequestsRelations = relations(fulfillmentCommandRequests, ({ one }) => ({
  attempt: one(dispatchAttempts, {
    fields: [fulfillmentCommandRequests.attemptId],
    references: [dispatchAttempts.id],
  }),
}));

export const shipmentOperationsRelations = relations(shipmentOperations, ({ many }) => ({
  members: many(shipmentOperationMembers),
  waitingWorkItems: many(outboundBatchWorkItems),
}));

export const shipmentOperationMembersRelations = relations(shipmentOperationMembers, ({ one }) => ({
  operation: one(shipmentOperations, {
    fields: [shipmentOperationMembers.operationId],
    references: [shipmentOperations.id],
  }),
  shipment: one(shipments, {
    fields: [shipmentOperationMembers.shipmentId],
    references: [shipments.id],
  }),
}));

export const outboundBatchWorkItemsRelations = relations(outboundBatchWorkItems, ({ one }) => ({
  batch: one(outboundBatches, {
    fields: [outboundBatchWorkItems.batchId],
    references: [outboundBatches.id],
  }),
  shipment: one(shipments, {
    fields: [outboundBatchWorkItems.shipmentId],
    references: [shipments.id],
  }),
  waitingOperation: one(shipmentOperations, {
    fields: [outboundBatchWorkItems.waitingOperationId],
    references: [shipmentOperations.id],
  }),
}));

export const pickingPlansRelations = relations(pickingPlans, ({ one, many }) => ({
  batch: one(outboundBatches, {
    fields: [pickingPlans.batchId],
    references: [outboundBatches.id],
  }),
  members: many(pickingPlanMembers),
  allocations: many(pickingSourceAllocations),
}));

export const pickingPlanMembersRelations = relations(pickingPlanMembers, ({ one }) => ({
  plan: one(pickingPlans, {
    fields: [pickingPlanMembers.planId],
    references: [pickingPlans.id],
  }),
  shipment: one(shipments, {
    fields: [pickingPlanMembers.shipmentId],
    references: [shipments.id],
  }),
}));

export const pickingSourceAllocationsRelations = relations(pickingSourceAllocations, ({ one }) => ({
  plan: one(pickingPlans, {
    fields: [pickingSourceAllocations.planId],
    references: [pickingPlans.id],
  }),
  workItem: one(outboundBatchWorkItems, {
    fields: [pickingSourceAllocations.workItemId],
    references: [outboundBatchWorkItems.id],
  }),
  shipmentLine: one(shipmentLines, {
    fields: [pickingSourceAllocations.shipmentLineId],
    references: [shipmentLines.id],
  }),
  sourceLocation: one(locations, {
    fields: [pickingSourceAllocations.sourceLocationId],
    references: [locations.id],
  }),
}));

export const batchInventorySessionsRelations = relations(batchInventorySessions, ({ one, many }) => ({
  batch: one(outboundBatches, {
    fields: [batchInventorySessions.batchId],
    references: [outboundBatches.id],
  }),
  balances: many(batchInventorySessionBalances),
  events: many(batchInventorySessionEvents),
}));

export const batchInventorySessionBalancesRelations = relations(batchInventorySessionBalances, ({ one }) => ({
  session: one(batchInventorySessions, {
    fields: [batchInventorySessionBalances.sessionId],
    references: [batchInventorySessions.id],
  }),
  sku: one(skus, {
    fields: [batchInventorySessionBalances.skuId],
    references: [skus.id],
  }),
  sourceLocation: one(locations, {
    fields: [batchInventorySessionBalances.sourceLocationId],
    references: [locations.id],
  }),
  shipmentLine: one(shipmentLines, {
    fields: [batchInventorySessionBalances.shipmentLineId],
    references: [shipmentLines.id],
  }),
}));

export const batchInventorySessionEventsRelations = relations(batchInventorySessionEvents, ({ one }) => ({
  session: one(batchInventorySessions, {
    fields: [batchInventorySessionEvents.sessionId],
    references: [batchInventorySessions.id],
  }),
  sku: one(skus, {
    fields: [batchInventorySessionEvents.skuId],
    references: [skus.id],
  }),
  fromSourceLocation: one(locations, {
    fields: [batchInventorySessionEvents.fromSourceLocationId],
    references: [locations.id],
    relationName: 'sessionEventFromSource',
  }),
  toSourceLocation: one(locations, {
    fields: [batchInventorySessionEvents.toSourceLocationId],
    references: [locations.id],
    relationName: 'sessionEventToSource',
  }),
  fromShipmentLine: one(shipmentLines, {
    fields: [batchInventorySessionEvents.fromShipmentLineId],
    references: [shipmentLines.id],
    relationName: 'sessionEventFromLine',
  }),
  toShipmentLine: one(shipmentLines, {
    fields: [batchInventorySessionEvents.toShipmentLineId],
    references: [shipmentLines.id],
    relationName: 'sessionEventToLine',
  }),
}));

export const totesRelations = relations(totes, ({ one, many }) => ({
  warehouse: one(warehouses, {
    fields: [totes.warehouseId],
    references: [warehouses.id],
  }),
  assignments: many(shipmentToteAssignments),
}));

export const shipmentToteAssignmentsRelations = relations(shipmentToteAssignments, ({ one }) => ({
  shipment: one(shipments, {
    fields: [shipmentToteAssignments.shipmentId],
    references: [shipments.id],
  }),
  tote: one(totes, {
    fields: [shipmentToteAssignments.toteId],
    references: [totes.id],
  }),
}));

export const dispatchAttemptsRelations = relations(dispatchAttempts, ({ one, many }) => ({
  shipment: one(shipments, {
    fields: [dispatchAttempts.shipmentId],
    references: [shipments.id],
  }),
  stockJournal: one(stockJournals, {
    fields: [dispatchAttempts.stockJournalId],
    references: [stockJournals.id],
    relationName: 'dispatchJournal',
  }),
  reversalJournal: one(stockJournals, {
    fields: [dispatchAttempts.reversalJournalId],
    references: [stockJournals.id],
    relationName: 'reversalJournal',
  }),
  tracking: many(shipmentTracking),
  sources: many(dispatchAttemptSources),
  commandRequests: many(fulfillmentCommandRequests),
}));

export const dispatchAttemptSourcesRelations = relations(dispatchAttemptSources, ({ one }) => ({
  dispatchAttempt: one(dispatchAttempts, {
    fields: [dispatchAttemptSources.dispatchAttemptId],
    references: [dispatchAttempts.id],
  }),
  shipmentLine: one(shipmentLines, {
    fields: [dispatchAttemptSources.shipmentLineId],
    references: [shipmentLines.id],
  }),
  sourceLocation: one(locations, {
    fields: [dispatchAttemptSources.sourceLocationId],
    references: [locations.id],
  }),
  stockEvent: one(stockEvents, {
    fields: [dispatchAttemptSources.stockEventId],
    references: [stockEvents.id],
  }),
}));

// Purchase Order Relations
export const purchaseOrdersRelations = relations(purchaseOrders, ({ one, many }) => ({
  lines: many(purchaseOrderLines),
  supplier: one(suppliers, {
    fields: [purchaseOrders.supplierId],
    references: [suppliers.id],
  }),
  sourceWarehouse: one(warehouses, {
    fields: [purchaseOrders.sourceWarehouseId],
    references: [warehouses.id],
    relationName: 'sourceWarehouse',
  }),
  destinationWarehouse: one(warehouses, {
    fields: [purchaseOrders.destinationWarehouseId],
    references: [warehouses.id],
    relationName: 'destinationWarehouse',
  }),
}));

export const purchaseOrderLinesRelations = relations(purchaseOrderLines, ({ one }) => ({
  purchaseOrder: one(purchaseOrders, {
    fields: [purchaseOrderLines.poId],
    references: [purchaseOrders.id],
  }),
  sku: one(skus, {
    fields: [purchaseOrderLines.skuId],
    references: [skus.id],
  }),
}));

export const purchaseOrderCartRelations = relations(purchaseOrderCart, ({ one }) => ({
  sku: one(skus, {
    fields: [purchaseOrderCart.skuId],
    references: [skus.id],
  }),
}));

// Inbound Relations
export const inboundReceiptsRelations = relations(inboundReceipts, ({ one, many }) => ({
  warehouse: one(warehouses, {
    fields: [inboundReceipts.warehouseId],
    references: [warehouses.id],
  }),
  location: one(locations, {
    fields: [inboundReceipts.locationId],
    references: [locations.id],
  }),
  journal: one(stockJournals, {
    fields: [inboundReceipts.journalId],
    references: [stockJournals.id],
  }),
  lines: many(inboundReceiptLines),
}));

export const inboundReceiptLinesRelations = relations(inboundReceiptLines, ({ one }) => ({
  receipt: one(inboundReceipts, {
    fields: [inboundReceiptLines.receiptId],
    references: [inboundReceipts.id],
  }),
  sku: one(skus, {
    fields: [inboundReceiptLines.skuId],
    references: [skus.id],
  }),
  originLocation: one(locations, {
    fields: [inboundReceiptLines.originLocationId],
    references: [locations.id],
  }),
  stockEvent: one(stockEvents, {
    fields: [inboundReceiptLines.eventId],
    references: [stockEvents.id],
  }),
}));

// Movement Relations
export const movementJobsRelations = relations(movementJobs, ({ one, many }) => ({
  warehouse: one(warehouses, {
    fields: [movementJobs.warehouseId],
    references: [warehouses.id],
  }),
  journal: one(stockJournals, {
    fields: [movementJobs.journalId],
    references: [stockJournals.id],
  }),
  lines: many(movementJobLines),
}));

export const movementJobLinesRelations = relations(movementJobLines, ({ one }) => ({
  job: one(movementJobs, {
    fields: [movementJobLines.jobId],
    references: [movementJobs.id],
  }),
  sku: one(skus, {
    fields: [movementJobLines.skuId],
    references: [skus.id],
  }),
  fromLocation: one(locations, {
    fields: [movementJobLines.fromLocationId],
    references: [locations.id],
  }),
  toLocation: one(locations, {
    fields: [movementJobLines.toLocationId],
    references: [locations.id],
  }),
  event: one(stockEvents, {
    fields: [movementJobLines.eventId],
    references: [stockEvents.id],
  }),
}));

// Product-SKU Mapping Relations
export const productSkuMappingsRelations = relations(productSkuMappings, ({ one, many }) => ({
  warehouse: one(warehouses, {
    fields: [productSkuMappings.warehouseId],
    references: [warehouses.id],
  }),
  items: many(productSkuMappingItems),
}));

export const productSkuMappingItemsRelations = relations(productSkuMappingItems, ({ one }) => ({
  mapping: one(productSkuMappings, {
    fields: [productSkuMappingItems.mappingId],
    references: [productSkuMappings.id],
  }),
  sku: one(skus, {
    fields: [productSkuMappingItems.skuId],
    references: [skus.id],
  }),
}));

// Settings Relations
export const settingsRelations = relations(settings, ({ one }) => ({
  warehouse: one(warehouses, {
    fields: [settings.warehouseId],
    references: [warehouses.id],
  }),
}));

// Stocktaking Relations
export const stocktakingSessionsRelations = relations(stocktakingSessions, ({ one, many }) => ({
  warehouse: one(warehouses, {
    fields: [stocktakingSessions.warehouseId],
    references: [warehouses.id],
  }),
  lines: many(stocktakingLines),
  adjustments: many(stocktakingAdjustments),
}));

export const stocktakingLinesRelations = relations(stocktakingLines, ({ one }) => ({
  session: one(stocktakingSessions, {
    fields: [stocktakingLines.sessionId],
    references: [stocktakingSessions.id],
  }),
  sku: one(skus, {
    fields: [stocktakingLines.skuId],
    references: [skus.id],
  }),
  location: one(locations, {
    fields: [stocktakingLines.locationId],
    references: [locations.id],
  }),
}));

export const stocktakingAdjustmentsRelations = relations(stocktakingAdjustments, ({ one }) => ({
  session: one(stocktakingSessions, {
    fields: [stocktakingAdjustments.sessionId],
    references: [stocktakingSessions.id],
  }),
  line: one(stocktakingLines, {
    fields: [stocktakingAdjustments.lineId],
    references: [stocktakingLines.id],
  }),
  stockEvent: one(stockEvents, {
    fields: [stocktakingAdjustments.stockEventId],
    references: [stockEvents.id],
  }),
}));

export const wmsRelations = {
  holdersRelations,
  suppliersRelations,
  supplierCategoriesRelations,
  supplierCategoryMappingsRelations,
  categoriesRelations,
  deliveryProfilesRelations,

  // SKU Relations
  skusRelations,
  skuGroupsRelations,
  skuManagersRelations,
  skuLocationMovementsRelations,
  skuSuppliersRelations,
  skuCategoriesRelations,
  skuBarcodesRelations,
  skuImagesRelations,

  // Warehouse & Location Relations
  warehousesRelations,
  locationColumnsRelations,
  locationRacksRelations,
  locationsRelations,

  // Stock Relations
  stockJournalsRelations,
  stockEventsRelations,
  stockLedgersRelations,
  stockReservationsRelations,

  // Product Matching Relations
  productMatchingsRelations,
  productVariantSkuLinksRelations,

  // Sales Order Relations
  salesOrdersRelations,
  salesOrderLinesRelations,
  orderEventsRelations,
  salesOrderCancellationsRelations,

  // Fulfillment Order Relations
  fulfillmentOrdersRelations,
  fulfillmentOrderCreationBacklogsRelations,
  fulfillmentOrderItemsRelations,

  // Outbound Relations
  outboundBatchesRelations,

  // Shipment Relations
  shipmentsRelations,
  shipmentLinesRelations,
  shipmentTrackingRelations,

  // Outbound V2 Relations
  fulfillmentCommandRequestsRelations,
  shipmentOperationsRelations,
  shipmentOperationMembersRelations,
  outboundBatchWorkItemsRelations,
  pickingPlansRelations,
  pickingPlanMembersRelations,
  pickingSourceAllocationsRelations,
  batchInventorySessionsRelations,
  batchInventorySessionBalancesRelations,
  batchInventorySessionEventsRelations,
  totesRelations,
  shipmentToteAssignmentsRelations,
  dispatchAttemptsRelations,
  dispatchAttemptSourcesRelations,

  // Purchase Order Relations
  purchaseOrdersRelations,
  purchaseOrderLinesRelations,
  purchaseOrderCartRelations,

  // Inbound Relations
  inboundReceiptsRelations,
  inboundReceiptLinesRelations,

  // Movement Relations
  movementJobsRelations,
  movementJobLinesRelations,

  // Product-SKU Mapping Relations
  productSkuMappingsRelations,
  productSkuMappingItemsRelations,

  // Settings Relations
  settingsRelations,

  // Stocktaking Relations
  stocktakingSessionsRelations,
  stocktakingLinesRelations,
  stocktakingAdjustmentsRelations,
} as const;

// Complete schema for queries (includes both tables and views)
export const wmsSchema = {
  ...wmsTables,
  ...wmsViews,
  ...wmsRelations,
} as const;

export type DbTx = TxFor<typeof wmsSchema>;

/*───────────────────────────
 * TABLE TYPES (Select/Insert)
 *──────────────────────────*/

// Supplier Types
export type ShipmentOperationType = (typeof shipmentOperationTypeEnum.enumValues)[number];
export type Supplier = InferSelectModel<typeof suppliers>;
export type NewSupplier = InferInsertModel<typeof suppliers>;

// Replenishment statistics layer (#743 A)
export type ReplenishmentSettings = InferSelectModel<typeof replenishmentSettings>;
export type SkuDemandDaily = InferSelectModel<typeof skuDemandDaily>;
export type NewSkuDemandDaily = InferInsertModel<typeof skuDemandDaily>;
export type SkuDemandProfile = InferSelectModel<typeof skuDemandProfiles>;
export type NewSkuDemandProfile = InferInsertModel<typeof skuDemandProfiles>;
export type SupplierLeadTimeProfile = InferSelectModel<typeof supplierLeadTimeProfiles>;
export type RouteLeadTimeProfile = InferSelectModel<typeof routeLeadTimeProfiles>;

// Replenishment rule layer (#743 B)
export type ReplenishmentGradeRule = InferSelectModel<typeof replenishmentGradeRules>;
export type ReplenishmentSupplierRule = InferSelectModel<typeof replenishmentSupplierRules>;
export type ReplenishmentRouteRule = InferSelectModel<typeof replenishmentRouteRules>;
export type ReplenishmentSkuOverride = InferSelectModel<typeof replenishmentSkuOverrides>;
export type NewReplenishmentSkuOverride = InferInsertModel<typeof replenishmentSkuOverrides>;

export type SupplierCategory = InferSelectModel<typeof supplierCategories>;
export type NewSupplierCategory = InferInsertModel<typeof supplierCategories>;

export type SupplierCategoryMapping = InferSelectModel<typeof supplierCategoryMappings>;
export type NewSupplierCategoryMapping = InferInsertModel<typeof supplierCategoryMappings>;

// Holder Types
export type Holder = InferSelectModel<typeof holders>;
export type NewHolder = InferInsertModel<typeof holders>;

// SKU Types
export type Sku = InferSelectModel<typeof skus>;
export type NewSku = InferInsertModel<typeof skus>;

export type SkuSupplier = InferSelectModel<typeof skuSuppliers>;
export type NewSkuSupplier = InferInsertModel<typeof skuSuppliers>;

export type SkuBarcode = InferSelectModel<typeof skuBarcodes>;
export type NewSkuBarcode = InferInsertModel<typeof skuBarcodes>;

export type SkuImage = InferSelectModel<typeof skuImages>;
export type NewSkuImage = InferInsertModel<typeof skuImages>;

export type Category = InferSelectModel<typeof categories>;
export type NewCategory = InferInsertModel<typeof categories>;

export type SkuCategory = InferSelectModel<typeof skuCategories>;
export type NewSkuCategory = InferInsertModel<typeof skuCategories>;

export type SkuManager = InferSelectModel<typeof skuManagers>;
export type NewSkuManager = InferInsertModel<typeof skuManagers>;

export type SkuLocationMovement = InferSelectModel<typeof skuLocationMovements>;
export type NewSkuLocationMovement = InferInsertModel<typeof skuLocationMovements>;

export type SkuGroup = InferSelectModel<typeof skuGroups>;
export type NewSkuGroup = InferInsertModel<typeof skuGroups>;

export type DeliveryProfile = InferSelectModel<typeof deliveryProfiles>;
export type NewDeliveryProfile = InferInsertModel<typeof deliveryProfiles>;

// Warehouse & Location Types
export type Warehouse = InferSelectModel<typeof warehouses>;
export type NewWarehouse = InferInsertModel<typeof warehouses>;

export type LocationColumn = InferSelectModel<typeof locationColumns>;
export type NewLocationColumn = InferInsertModel<typeof locationColumns>;

export type LocationRack = InferSelectModel<typeof locationRacks>;
export type NewLocationRack = InferInsertModel<typeof locationRacks>;

export type Location = InferSelectModel<typeof locations>;
export type NewLocation = InferInsertModel<typeof locations>;

// Stock Types
export type StockJournal = InferSelectModel<typeof stockJournals>;
export type NewStockJournal = InferInsertModel<typeof stockJournals>;

export type StockEvent = InferSelectModel<typeof stockEvents>;
export type NewStockEvent = InferInsertModel<typeof stockEvents>;

export type StockEventDetail = InferSelectModel<typeof stockEventDetails>;
export type StockEventNote = InferSelectModel<typeof stockEventNotes>;
export type StockEventEdit = InferSelectModel<typeof stockEventEdits>;
export type NewStockEventEdit = InferInsertModel<typeof stockEventEdits>;

export type StockLedger = InferSelectModel<typeof stockLedgers>;
export type NewStockLedger = InferInsertModel<typeof stockLedgers>;

export type StockSummary = InferSelectViewModel<typeof stockSummary>;

// Product Matching Types
export type ProductMatching = InferSelectModel<typeof productMatchings>;
export type NewProductMatching = InferInsertModel<typeof productMatchings>;

export type ProductVariantSkuLink = InferSelectModel<typeof productVariantSkuLinks>;
export type NewProductVariantSkuLink = InferInsertModel<typeof productVariantSkuLinks>;

export type ProductSellableQuantityProjection = InferSelectModel<typeof productSellableQuantityProjections>;
export type NewProductSellableQuantityProjection = InferInsertModel<typeof productSellableQuantityProjections>;

// Sales Order Types
export type SalesOrder = InferSelectModel<typeof salesOrders>;
export type NewSalesOrder = InferInsertModel<typeof salesOrders>;

export type SalesOrderLine = InferSelectModel<typeof salesOrderLines>;
export type SalesOrderLineComposition = InferSelectModel<typeof salesOrderLineCompositions>;
export type NewSalesOrderLine = InferInsertModel<typeof salesOrderLines>;

export type OrderEvent = InferSelectModel<typeof orderEvents>;
export type NewOrderEvent = InferInsertModel<typeof orderEvents>;

export type BusinessLink = InferSelectModel<typeof businessLinks>;
export type NewBusinessLink = InferInsertModel<typeof businessLinks>;

export type SalesOrderAmendment = InferSelectModel<typeof salesOrderAmendments>;
export type NewSalesOrderAmendment = InferInsertModel<typeof salesOrderAmendments>;

export type OrderProgressRow = InferSelectModel<typeof orderProgress>;
export type OrderReconcileStateRow = InferSelectModel<typeof orderReconcileState>;
export type SalesOrderRefundWait = InferSelectModel<typeof salesOrderRefundWaits>;
export type ShipmentReconcileStateRow = InferSelectModel<typeof shipmentReconcileState>;

export type SalesOrderCancellation = InferSelectModel<typeof salesOrderCancellations>;
export type NewSalesOrderCancellation = InferInsertModel<typeof salesOrderCancellations>;

export type MergeGroup = InferSelectModel<typeof mergeGroups>;
export type NewMergeGroup = InferInsertModel<typeof mergeGroups>;

// Reservation Types
export type StockReservation = InferSelectModel<typeof stockReservations>;
export type NewStockReservation = InferInsertModel<typeof stockReservations>;

// Fulfillment Types
export type FulfillmentOrder = InferSelectModel<typeof fulfillmentOrders>;
export type NewFulfillmentOrder = InferInsertModel<typeof fulfillmentOrders>;

export type FulfillmentOrderCreationBacklog = InferSelectModel<typeof fulfillmentOrderCreationBacklogs>;
export type NewFulfillmentOrderCreationBacklog = InferInsertModel<typeof fulfillmentOrderCreationBacklogs>;

export type FulfillmentOrderItem = InferSelectModel<typeof fulfillmentOrderItems>;
export type NewFulfillmentOrderItem = InferInsertModel<typeof fulfillmentOrderItems>;

export type OutboundBatch = InferSelectModel<typeof outboundBatches>;
export type NewOutboundBatch = InferInsertModel<typeof outboundBatches>;

// Shipment Types
export type Shipment = InferSelectModel<typeof shipments>;
export type NewShipment = InferInsertModel<typeof shipments>;

export type ShipmentLine = InferSelectModel<typeof shipmentLines>;
export type NewShipmentLine = InferInsertModel<typeof shipmentLines>;

export type ShipmentTracking = InferSelectModel<typeof shipmentTracking>;
export type NewShipmentTracking = InferInsertModel<typeof shipmentTracking>;

// Policy & Settings Types
export type SalesVariantPolicy = InferSelectModel<typeof salesVariantPolicies>;
export type NewSalesVariantPolicy = InferInsertModel<typeof salesVariantPolicies>;

export type Setting = InferSelectModel<typeof settings>;
export type NewSetting = InferInsertModel<typeof settings>;

export type Holiday = InferSelectModel<typeof holidays>;
export type NewHoliday = InferInsertModel<typeof holidays>;

// Purchase Order Types
export type PurchaseOrder = InferSelectModel<typeof purchaseOrders>;
export type NewPurchaseOrder = InferInsertModel<typeof purchaseOrders>;

export type PurchaseOrderLine = InferSelectModel<typeof purchaseOrderLines>;
export type NewPurchaseOrderLine = InferInsertModel<typeof purchaseOrderLines>;

export type PurchaseOrderReceiptLine = InferSelectModel<typeof purchaseOrderReceiptLines>;
export type NewPurchaseOrderReceiptLine = InferInsertModel<typeof purchaseOrderReceiptLines>;
export type PurchaseOrderInspection = InferSelectModel<typeof purchaseOrderInspections>;
export type PurchaseOrderInspectionDiscrepancy = InferSelectModel<typeof purchaseOrderInspectionDiscrepancies>;

export type PurchaseOrderCart = InferSelectModel<typeof purchaseOrderCart>;
export type NewPurchaseOrderCart = InferInsertModel<typeof purchaseOrderCart>;

// Inbound Types
export type InboundReceipt = InferSelectModel<typeof inboundReceipts>;
export type NewInboundReceipt = InferInsertModel<typeof inboundReceipts>;

export type InboundReceiptLine = InferSelectModel<typeof inboundReceiptLines>;
export type NewInboundReceiptLine = InferInsertModel<typeof inboundReceiptLines>;
export type InboundShipment = InferSelectModel<typeof inboundShipments>;
export type InboundShipmentBox = InferSelectModel<typeof inboundShipmentBoxes>;
export type InboundShipmentLine = InferSelectModel<typeof inboundShipmentLines>;
export type InboundShipmentBoxCount = InferSelectModel<typeof inboundShipmentBoxCounts>;

export type InboundWorkLog = InferSelectModel<typeof inboundWorkLogs>;
export type NewInboundWorkLog = InferInsertModel<typeof inboundWorkLogs>;

// Movement Types
export type MovementJob = InferSelectModel<typeof movementJobs>;
export type NewMovementJob = InferInsertModel<typeof movementJobs>;

export type MovementJobLine = InferSelectModel<typeof movementJobLines>;
export type NewMovementJobLine = InferInsertModel<typeof movementJobLines>;

export type MovementWorkLog = InferSelectModel<typeof movementWorkLogs>;
export type NewMovementWorkLog = InferInsertModel<typeof movementWorkLogs>;

// Audit Types
export type AuditLog = InferSelectModel<typeof auditLogs>;
export type NewAuditLog = InferInsertModel<typeof auditLogs>;

// Stocktaking Types
export type StocktakingSession = InferSelectModel<typeof stocktakingSessions>;
export type NewStocktakingSession = InferInsertModel<typeof stocktakingSessions>;

export type StocktakingLine = InferSelectModel<typeof stocktakingLines>;
export type NewStocktakingLine = InferInsertModel<typeof stocktakingLines>;

export type StocktakingAdjustment = InferSelectModel<typeof stocktakingAdjustments>;
export type NewStocktakingAdjustment = InferInsertModel<typeof stocktakingAdjustments>;

// Product-SKU Mapping Types
export type ProductSkuMapping = InferSelectModel<typeof productSkuMappings>;
export type NewProductSkuMapping = InferInsertModel<typeof productSkuMappings>;

export type ProductSkuMappingItem = InferSelectModel<typeof productSkuMappingItems>;
export type NewProductSkuMappingItem = InferInsertModel<typeof productSkuMappingItems>;

// Waybill Types
export type Waybill = InferSelectModel<typeof waybills>;
export type NewWaybill = InferInsertModel<typeof waybills>;
export type WaybillLabelPrint = InferSelectModel<typeof waybillLabelPrints>;
export type WaybillPrintRequest = InferSelectModel<typeof waybillPrintRequests>;
export type DemoCarrierShipment = InferSelectModel<typeof demoCarrierShipments>;

// Outbound V2 expand model types
export type FulfillmentCommandRequest = InferSelectModel<typeof fulfillmentCommandRequests>;
export type NewFulfillmentCommandRequest = InferInsertModel<typeof fulfillmentCommandRequests>;
export type ShipmentOperation = InferSelectModel<typeof shipmentOperations>;
export type NewShipmentOperation = InferInsertModel<typeof shipmentOperations>;
export type ShipmentOperationMember = InferSelectModel<typeof shipmentOperationMembers>;
export type NewShipmentOperationMember = InferInsertModel<typeof shipmentOperationMembers>;
export type OutboundBatchWorkItem = InferSelectModel<typeof outboundBatchWorkItems>;
export type NewOutboundBatchWorkItem = InferInsertModel<typeof outboundBatchWorkItems>;
export type PickingPlan = InferSelectModel<typeof pickingPlans>;
export type NewPickingPlan = InferInsertModel<typeof pickingPlans>;
export type PickingPlanMember = InferSelectModel<typeof pickingPlanMembers>;
export type NewPickingPlanMember = InferInsertModel<typeof pickingPlanMembers>;
export type PickingSourceAllocation = InferSelectModel<typeof pickingSourceAllocations>;
export type NewPickingSourceAllocation = InferInsertModel<typeof pickingSourceAllocations>;
export type BatchInventorySession = InferSelectModel<typeof batchInventorySessions>;
export type NewBatchInventorySession = InferInsertModel<typeof batchInventorySessions>;
export type BatchInventorySessionBalance = InferSelectModel<typeof batchInventorySessionBalances>;
export type NewBatchInventorySessionBalance = InferInsertModel<typeof batchInventorySessionBalances>;
export type BatchInventorySessionEvent = InferSelectModel<typeof batchInventorySessionEvents>;
export type NewBatchInventorySessionEvent = InferInsertModel<typeof batchInventorySessionEvents>;
export type Tote = InferSelectModel<typeof totes>;
export type NewTote = InferInsertModel<typeof totes>;
export type ShipmentToteAssignment = InferSelectModel<typeof shipmentToteAssignments>;
export type NewShipmentToteAssignment = InferInsertModel<typeof shipmentToteAssignments>;
export type DispatchAttempt = InferSelectModel<typeof dispatchAttempts>;
export type NewDispatchAttempt = InferInsertModel<typeof dispatchAttempts>;
export type DispatchAttemptSource = InferSelectModel<typeof dispatchAttemptSources>;
export type NewDispatchAttemptSource = InferInsertModel<typeof dispatchAttemptSources>;

/*───────────────────────────
 * BC-aliased exports (monolith)
 * Phase 3에서 WMS schema를 그대로 복사. Phase 4/5/6에서 BC별로 분리 예정.
 *──────────────────────────*/
export const inventoryTables = wmsTables;
export const inventorySchema = wmsSchema;
export type InventorySchema = typeof wmsSchema;
