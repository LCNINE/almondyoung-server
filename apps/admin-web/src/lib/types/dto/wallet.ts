import type { RefundKind } from '@/lib/api/domains/wallet/refund-kind';

// ─── Payment Intent ─────────────────────────────────────────────────────────

export interface PaymentIntentListItem {
  id: string;
  payableAmount: number;
  currency: string;
  status: string;
  displayStatus?: string;
  refundedAmount?: number;
  userId: string | null;
  paymentMethodType: string | null;
  /** 토스 가상계좌 발급 건 여부. BANK_TRANSFER 일 때만 의미 있음 (구 직접입금 건과 구분). */
  tossVirtualAccount: boolean;
  createdAt: string;
}

export interface PaymentIntentDetail {
  id: string;
  payableAmount: number;
  currency: string;
  status: string;
  displayStatus?: string;
  refundedAmount?: number;
  userId: string | null;
  paymentMethodId: string | null;
  /** 토스 가상계좌 발급 건 여부. BANK_TRANSFER 일 때만 의미 있음 (구 직접입금 건과 구분). */
  tossVirtualAccount: boolean;
  clientSecret: string;
  returnUrl: string | null;
  metadata: Record<string, unknown>;
  expiresAt: string;
  createdAt: string;
  updatedAt: string;
  items: PaymentIntentItemDto[];
  orderDiscounts: OrderDiscountDto[];
  charges: ChargeDto[];
  refunds: RefundDto[];
  paymentMethod: PaymentMethodSummaryDto | null;
}

export interface PaymentIntentItemDto {
  id: string;
  lineId: string;
  name: string;
  itemType: string | null;
  unitPrice: number;
  quantity: number;
  baseAmount: number;
  itemDiscountPerUnitTotal: number;
  itemDiscountFlatTotal: number;
  payableAmount: number;
  discounts: ItemDiscountDto[];
}

export interface ItemDiscountDto {
  id: string;
  kind: string;
  amount: number;
  name: string | null;
  discountRefId: string | null;
}

export interface OrderDiscountDto {
  id: string;
  kind: string;
  amount: number;
  name: string | null;
  discountRefId: string | null;
}

// ─── Charge ─────────────────────────────────────────────────────────────────

export interface ChargeDto {
  id: string;
  intentId: string;
  paymentMethodId: string;
  amount: number;
  currency: string;
  operation: string;
  status: string;
  providerTransactionId: string | null;
  errorCode: string | null;
  errorMessage: string | null;
  createdAt: string;
  updatedAt: string;
}

// ─── Refund ─────────────────────────────────────────────────────────────────

export interface RefundDto {
  paymentMethodType?: string | null;
  refundReceiveAccount?: {
    bank: string;
    accountNumber: string;
    holderName: string;
  } | null;
  id: string;
  chargeId: string;
  intentId: string;
  status: string;
  amount: number;
  currency: string;
  reasonCode: string | null;
  reasonMessage: string | null;
  /** 환불 종류. null 은 모름(옛 행) */
  kind?: RefundKind | null;
  createdAt: string;
  manualConfirmable: boolean;
  /** wallet PR 1 — 'MANUAL' 은 PG 없이 송금 대기 */
  execution?: 'AUTO' | 'MANUAL';
  /** FAILED 일 때 실패 코드(토스 오류 코드 등). 그 밖엔 null */
  failureCode?: string | null;
  /** FAILED 일 때만: 같은 환불을 다시 시도하면 될 수 있는가. null 은 분류 전 옛 행 */
  retryable?: boolean | null;
}

// ─── Payment Method ─────────────────────────────────────────────────────────

export interface PaymentMethodSummaryDto {
  id: string;
  userId: string;
  type: string;
  displayName: string | null;
  createdAt: string;
}

// ─── State Transition ───────────────────────────────────────────────────────

export interface StateTransitionDto {
  id: string;
  entityType: string;
  entityId: string;
  previousStatus: string;
  newStatus: string;
  triggeredByType: string;
  triggeredById: string | null;
  correlationId: string;
  occurredAt: string;
  /** 'KIND_CHANGED' 등 전이 사유 */
  reasonCode?: string | null;
  payload?: Record<string, unknown> | null;
}

// ─── Bank Transfer ──────────────────────────────────────────────────────────

export interface PendingBankTransferDto {
  id: string;
  payableAmount: number;
  currency: string;
  userId: string | null;
  bankName: string | null;
  accountNumber: string | null;
  accountHolder: string | null;
  /** 실제 입금 기대금액 (포인트 차감 후). 스냅샷 없는 구건은 null */
  depositAmount: number | null;
  /** 토스 가상계좌 발급 건 여부 (false = 구 국민은행 직접입금 건) */
  tossVirtualAccount: boolean;
  createdAt: string;
}

export interface RefundRequestDto {
  id: string;
  intentId: string;
  chargeId: string;
  userId: string | null;
  amount: number;
  currency: string;
  bankCode: string;
  bankName: string | null;
  accountNumber: string;
  holderName: string;
  status: 'REQUESTED' | 'APPROVED' | 'REJECTED' | 'CANCELED';
  reason: string | null;
  adminNote: string | null;
  createdAt: string;
}

// ─── Points ─────────────────────────────────────────────────────────────────

export interface PointsBalanceDto {
  confirmed: number;
  reserved: number;
  available: number;
}

export interface PointsEventDto {
  id: string;
  userId: string;
  eventType: string;
  amount: number;
  originalEventId: string | null;
  reasonCode: string | null;
  expiresAt: string | null;
  createdAt: string;
}

export interface TopPointUserDto {
  userId: string;
  balance: number;
}

// ─── Points Stats ────────────────────────────────────────────────────────────

export interface PointsStatsDto {
  totalEarned: number;
  totalRedeemed: number;
  totalCancelled: number;
  currentCirculating: number;
}

export interface BatchEarnResultDto {
  succeeded: string[];
  failed: Array<{ userId: string; reason: string }>;
}

// ─── Query & Pagination ─────────────────────────────────────────────────────

export interface PaymentIntentListQuery {
  page?: number;
  limit?: number;
  q?: string;
  /** 구매자 이름 검색을 user-service에서 해석한 userId 목록(콤마 구분) */
  userIds?: string;
  status?: string;
  paymentMethodType?: string;
  dateFrom?: string;
  dateTo?: string;
  sort?: string;
  order?: string;
}

export interface RefundListQuery {
  page?: number;
  limit?: number;
  status?: string;
  kind?: string;
  intentId?: string;
  intentIds?: string[];
  dateFrom?: string;
  dateTo?: string;
}

export interface PaginatedResponse<T> {
  data: T[];
  total: number;
  page: number;
  limit: number;
}

// ── Recurring Billing Admin ──────────────────────────────────────────────────

export type AdminRecurringBillingIssueType =
  | 'PROVIDER_METHOD'
  | 'PROVIDER_MANDATE'
  | 'PROVIDER_CHARGE'
  | 'PAYMENT_INTENT'
  | 'CONTRACT';

export interface AdminRecurringBillingRow {
  issueType: AdminRecurringBillingIssueType;
  severity: 'INFO' | 'WARNING' | 'CRITICAL';
  needsAction: boolean;
  userId: string;
  providerType: string;
  billingMethodId?: string;
  billingAgreementId?: string;
  subscriberRef?: string;
  subscriberType?: string;
  amount?: number;
  actualAmount?: number | null;
  paymentIntentId?: string;
  paymentIntentStatus?: string;
  chargeId?: string;
  chargeStatus?: string;
  providerState?: {
    cmsMemberId?: string;
    cmsMemberRowId?: string;
    cmsMemberStatus?: 'PENDING' | 'REGISTERED' | 'FAILED' | 'DELETED';
    agreementStatus?: string | null;
    withdrawalId?: string;
    transactionId?: string;
    withdrawalStatus?:
      | 'REQUESTED'
      | 'PROCESSING'
      | 'SUCCEEDED'
      | 'FAILED'
      | 'DELETED';
    paymentDate?: string;
    resultCode?: string | null;
    resultMessage?: string | null;
    rawStatus?: string | null;
  };
  createdAt: string;
  updatedAt: string;
}

// ── Payment method catalog & regions ────────────────────────────────────────

export interface PaymentMethodCatalogDto {
  id: string;
  policyId: string | null;
  code: string;
  displayName: string;
  description: string | null;
  isEnabled: boolean;
  sortOrder: number;
  supportStatus: 'supported' | 'retired';
  isRetired: boolean;
  kind: 'gateway' | 'ledger' | null;
  publicExposure: 'checkout' | 'billing' | 'internal' | null;
  capabilities: Array<
    'checkout' | 'points' | 'manual_transfer' | 'recurring_billing' | 'refund'
  >;
}

export interface UpdateCatalogPayload {
  isEnabled?: boolean;
  sortOrder?: number;
}

export interface RegionDto {
  id: string;
  code: string;
  name: string;
  isActive: boolean;
  sortOrder: number;
}

export interface CreateRegionPayload {
  code: string;
  name: string;
  isActive?: boolean;
  sortOrder?: number;
}

export interface UpdateRegionPayload {
  name?: string;
  isActive?: boolean;
  sortOrder?: number;
}

export interface RegionMethodMatrixItem {
  code: string;
  displayName: string;
  description: string | null;
  globalEnabled: boolean;
  regionEnabled: boolean;
  available: boolean;
  sortOrder: number;
  supportStatus: 'supported' | 'retired';
  isRetired: boolean;
  kind: 'gateway' | 'ledger' | null;
  publicExposure: 'checkout' | 'billing' | 'internal' | null;
  capabilities: Array<
    'checkout' | 'points' | 'manual_transfer' | 'recurring_billing' | 'refund'
  >;
}

export interface RegionMethodMatrixResponse {
  region: RegionDto;
  items: RegionMethodMatrixItem[];
}

export interface PutRegionMethodItem {
  code: string;
  isEnabled: boolean;
  sortOrder?: number;
}

export interface AdminRecurringBillingOverview {
  needsAction: number;
  memberPending: number;
  memberFailed: number;
  withdrawalRequested: number;
  settlementPending: number;
  withdrawalFailed: number;
  /** 인보이스 미수 지표(ADR-0027 §6) */
  invoicePastDue: number;
  invoiceUncollectible: number;
  invoiceMandateRejected: number;
}

/** 정기결제 «돈» 요약의 한 칸 — 금액(원)과 청구 건수 */
export interface RecurringBillingMoney {
  amount: number;
  invoices: number;
}

/** 멤버십 인보이스를 최초 출금 예정일(due_date)의 달로 묶은 한 달치 */
export interface RecurringBillingFinanceMonth {
  month: string;
  billed: RecurringBillingMoney;
  paid: RecurringBillingMoney;
  inProgress: RecurringBillingMoney;
  uncollectible: RecurringBillingMoney;
  mandateRejected: RecurringBillingMoney;
  /** 끝난 청구 금액 중 수금 비율. 끝난 청구가 없으면 null */
  collectionRate: number | null;
  retryRecovery: { recovered: number; lost: number; rate: number | null };
}

export interface AdminRecurringBillingListQuery {
  page?: number;
  limit?: number;
  // stuck/dunning/invoices/agreement-cleanup 은 wallet 이 아니라 membership 전용 엔드포인트를 쓰는
  // 화면 탭이다(같은 페이지의 뷰 전환이라 여기 함께 둔다).
  view?:
    | 'needs-action'
    | 'members'
    | 'withdrawals'
    | 'contracts'
    | 'stuck'
    | 'dunning'
    | 'invoices'
    | 'agreement-cleanup'
    | 'signup-missing';
  dateType?: 'updatedAt' | 'createdAt' | 'paymentDate' | 'nextBillingDate';
  dateFrom?: string;
  dateTo?: string;
  cmsMemberStatus?: 'PENDING' | 'REGISTERED' | 'FAILED' | 'DELETED';
  withdrawalStatus?:
    | 'REQUESTED'
    | 'PROCESSING'
    | 'SUCCEEDED'
    | 'FAILED'
    | 'DELETED';
  userId?: string;
  contractId?: string;
  cmsMemberId?: string;
  transactionId?: string;
  paymentIntentId?: string;
  providerType?: 'CMS_BATCH' | 'TOSS_BILLING' | 'NICEPAY_BILLING';
}

// ── 인보이스(ADR-0027) — 정기결제 청구 1건의 권위 상태 ─────────────────────────

export type AdminRecurringInvoiceStatus =
  | 'DRAFT'
  | 'OPEN'
  | 'MANDATE_PENDING'
  | 'ATTEMPTING'
  | 'PAST_DUE'
  | 'PAID'
  | 'UNCOLLECTIBLE'
  | 'MANDATE_REJECTED'
  | 'VOID';

export interface AdminRecurringInvoiceRow {
  id: string;
  status: AdminRecurringInvoiceStatus;
  subscriberType: string;
  subscriberRef: string;
  userId: string | null;
  billingMethodId: string;
  billingMethodDisplayName: string | null;
  amountDue: number;
  currency: string;
  periodStart: string;
  periodEnd: string;
  dueDate: string;
  attemptCount: number;
  maxAttempts: number;
  nextAttemptAt: string | null;
  finalizedAt: string | null;
  isExecutable: boolean;
  lastErrorCode: string | null;
  lastErrorMessage: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface AdminRecurringInvoiceListQuery {
  page?: number;
  limit?: number;
  status?: AdminRecurringInvoiceStatus;
  subscriberRef?: string;
  userId?: string;
}

// ── 현금영수증 (관리자) ──────────────────────────────────────────────────────
export type AdminCashReceiptType = '소득공제' | '지출증빙';

export interface AdminCashReceiptDto {
  id: string;
  intentId: string;
  type: AdminCashReceiptType;
  status: 'ISSUED' | 'CANCELED' | 'FAILED';
  amount: number;
  currency: string;
  receiptUrl: string | null;
  issueNumber: string | null;
  errorMessage: string | null;
  createdAt: string;
}

export interface IssueCashReceiptPayload {
  intentId: string;
  type: AdminCashReceiptType;
  customerIdentityNumber: string;
}

export type CashReceiptAttentionReason =
  | 'ISSUE_REJECTED'
  | 'CANCEL_REJECTED'
  | 'OUTCOME_UNKNOWN'
  | 'CANCEL_UNKNOWN'
  | 'STATUS_MISMATCH'
  | 'REISSUE_PENDING'
  | 'ONLY_AT_HYOSUNG'
  | 'AMOUNT_MISMATCH';

export interface CashReceiptAttentionItem {
  source: 'RECEIPT' | 'AUDIT';
  receiptId: string | null;
  providerReceiptId: string;
  userId: string | null;
  paymentDate: string | null;
  chargeAmount: number | null;
  refundedAmount: number | null;
  ours: { status: string; amount: number } | null;
  theirs: { status: string; amount: number | null } | null;
  reason: CashReceiptAttentionReason;
  reasonMessage: string | null;
  attentionAt: string;
  lastAttemptAt: string | null;
  attemptCount: number;
  autoRetrying: boolean;
}

export interface CashReceiptAttentionList {
  data: CashReceiptAttentionItem[];
  lastAuditAt: string | null;
}

export interface CashReceiptRetryResult {
  receiptId: string;
  status: string;
  attentionReason: string | null;
}

export interface CashReceiptAuditRetryResult {
  providerReceiptId: string;
  resolved: boolean;
}

// ── 통계 (수수료율 설정·수수료 요약·멤버십 수입) ─────────────────────────────
export type WalletPaymentMethodType =
  | 'POINTS'
  | 'CARD'
  | 'BANK_TRANSFER'
  | 'BNPL'
  | 'TOSS'
  | 'NICEPAY'
  | 'TOSS_BILLING'
  | 'NICEPAY_BILLING'
  | 'CMS_BATCH';

export interface FeeRateDto {
  id: string;
  methodType: WalletPaymentMethodType;
  /** 만분율(basis point): 2.9% = 290 */
  feeRateBp: number;
  effectiveFrom: string;
  memo: string | null;
  createdAt: string;
}

export interface CreateFeeRatePayload {
  methodType: WalletPaymentMethodType;
  feeRateBp: number;
  /** KST 적용 시작일, YYYY-MM-DD */
  effectiveFrom: string;
  memo?: string;
}

export interface FeeMethodSummaryDto {
  methodType: string;
  capturedAmount: number;
  capturedCount: number;
  refundedAmount: number;
  coveredAmount: number;
  uncoveredAmount: number;
  estimatedFee: number;
  appliedFeeRateBp: number | null;
}

export interface FeeSummaryDto {
  range: { from: string; to: string };
  methods: FeeMethodSummaryDto[];
  totals: {
    capturedAmount: number;
    refundedAmount: number;
    coveredAmount: number;
    uncoveredAmount: number;
    estimatedFee: number;
  };
}

/** 일별 결제(캡처)·환불. 금액과 건수를 같이 준다 — 표가 두 줄로 쓴다. */
export interface DailyPaymentPointDto {
  bucket: string;
  capturedAmount: number;
  capturedCount: number;
  refundedAmount: number;
  refundedCount: number;
}

export interface DailyPaymentsDto {
  range: { from: string; to: string };
  series: DailyPaymentPointDto[];
}

export interface DailyPointsDto {
  range: { from: string; to: string };
  series: Array<{ bucket: string; earnedAmount: number; earnedCount: number }>;
}

export interface MembershipRevenueDto {
  range: { from: string; to: string };
  totalAmount: number;
  invoiceCount: number;
  paymentCount: number;
  capturedAmount: number;
  refundedAmount: number;
  refundCount: number;
  series: Array<{ bucket: string; amount: number; count: number }>;
}

/** 상품 주문 환불(Medusa 결제만). 성장 화면이 목표 달성액에서 뺀다. */
export interface OrderRefundsDto {
  range: { from: string; to: string };
  totalAmount: number;
  refundCount: number;
  series: Array<{ day: string; amount: number; count: number }>;
}
