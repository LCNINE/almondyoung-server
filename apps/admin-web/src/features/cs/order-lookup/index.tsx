'use client';

// src/features/cs/order-lookup/index.tsx
// CS 주문조회 화면. 주문 이력 목록의 주문번호 링크(/cs?orderId=...)로 진입한다.
// 주문 라인에는 옵션 정보가 없고 PIM Variant 에만 있으므로, variantId 로 batch 조회해 옵션을 표시한다.

import {
  Fragment,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import { orders } from '@/lib/api/domains';
import { Can, CanOpen } from '@/components/auth/can';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import {
  SALES_CHANNEL_SITE_OPTIONS,
  siteLabel,
  type SalesChannelSite,
} from '@/lib/api/domains/sales-channel/vocabulary';
import type {
  OrderKeywordType,
  OrderSecondaryKeywordType,
  SalesOrderDto,
  SalesOrderStatus,
} from '@/lib/types/dto/orders';
import { useVariantsBatch } from '@/lib/services/products';
import { optionTextOf } from '@/features/order/history/utils/option-text';
import { UnknownOptionNotice } from './unknown-option-notice';
import { formatCustomerOrderNo } from '@/features/order/history/utils/customer-order-no';
import { AlmondDesignPrintCard } from '@/features/orders/almond-design/almond-design-print-card';
import {
  shipmentPhaseLabel,
  toShipmentPhase,
} from '@/lib/api/domains/orders/shipment-phase.shape';
import { useMedusaOrderById } from '@/lib/services/medusa-customers/queries';
import { paymentStatusLabel } from '@/features/customers/detail-window/lib/order-labels';
import {
  OrderFulfillmentSection,
  type FulfillmentDialogState,
} from './order-fulfillment-section';
import {
  CsFulfillmentWorkPanel,
  type FulfillmentWorkRequest,
} from './cs-fulfillment-work-panel';
import { SearchScopeNotice } from '@/components/common/search-scope-notice';
import { OrderStatusStrip } from './order-status-strip';
import { CsSearchWorkSummary } from './cs-search-work-summary';
import { useReadGate } from '@/features/main/read-gate';
import { CustomError } from '@/lib/api/customError';
import { RelatedOrders } from './related-orders';
import {
  OrderActionChoices,
  type OrderWorkAction,
} from './order-action-choices';
import {
  OrderWorkStatusContext,
  type OrderWorkStatus,
} from './order-work-status';
import { csLineTarget } from './cs-line-target';
import { orderSwitchDecision } from './order-switch-policy';
import { CsLineRecords } from './cs-line-records';
import { salesOrderStatusLabel } from './order-status-label';
import { shownChannelOrderNo } from '@/lib/utils/order-no';
import { parseServerError } from '@/lib/api/server-error';
import { csOrderDateRange, type CsDatePreset } from './cs-date-presets';
import { ContactLog } from '@/features/order/stall-board/cs/contact-log';
import { MemoEditor } from '@/features/order/stall-board/cs/memo-editor';
import { useUpdateSalesOrderMemo } from '@/lib/services/orders/mutations';
import { useMe } from '@/lib/services/auth/queries';
import {
  isMaskedText,
  type ContactOutcome,
} from '@/lib/api/domains/orders/order-cs.shape';
import {
  emptyCsDraft,
  type CsDraft,
  type CsDrafts,
  type SetCsDraft,
  withContact,
  withMemo,
} from '@/features/order/stall-board/cs/cs-drafts';
import {
  createBackGuard,
  LEAVE_MESSAGE,
  navigateTo,
  registerNavigationGuard,
  routeLinkClick,
  SENTINEL_KEY,
} from '@/lib/navigation-guard';
import { LinkedCsCasePanel } from './linked-cs-case-panel';
import { CsIntakeForm } from './cs-intake-form';
import {
  clearSafeContactDrafts,
  loadContactDraft,
  saveContactDraft,
} from './contact-draft-recovery';
import { loadCsIntakeDraft } from './cs-intake-recovery';
import { isLeavingAfterSignout, markCsDraftSignedOut } from './cs-draft-owner';
import { refreshCsIntakeOrder } from './cs-intake-refresh';
import { OrderBoxWaybills } from './order-box-waybills';
import { CsRecordTimeline } from './cs-record-timeline';
import { ReadOnlyContactLog } from './read-only-contact-log';
import { CancelActionGate } from './cancel-action-gate';
import { RecipientActionGate } from './recipient-action-gate';
import { LineCompositionActionGate } from './line-composition-action-gate';
import { SendExtraActionGate } from './send-extra-action-gate';
import { pendingCancelStorageKey } from './cancel-recovery';
import { pendingRecipientStorageKey } from './recipient-recovery';
import { lineCompositionStorageKey } from './line-composition-recovery';
import { sendExtraStorageKey } from './send-extra-recovery';
import { useCsSearchState } from './search-state';
import {
  orderActionReadinessKey,
  readOrderActionReadiness,
  type OrderActionReadinessView,
} from './order-action-readiness.client';

function formatWon(v?: number | null): string {
  if (v === undefined || v === null) return '-';
  return `${v.toLocaleString()}원`;
}

/** 중첩 PII 마스킹은 객체 경로에만 적용된다. 문자열 JSON은 해석하거나 표시하지 않는다. */
function parseAddress(sa: unknown): {
  recipient?: string;
  phone?: string;
  address?: string;
  personalCustomsCode?: string;
} {
  if (typeof sa !== 'object' || sa === null || Array.isArray(sa)) return {};
  const obj = sa as Record<string, unknown>;
  const string = (key: string) =>
    typeof obj[key] === 'string' ? obj[key] : undefined;
  const address =
    `${string('roadAddress') ?? ''} ${string('detailAddress') ?? ''}`.trim();
  return {
    recipient: string('recipientName'),
    phone: string('phone'),
    address: address || undefined,
    personalCustomsCode: string('personalCustomsCode'),
  };
}

/** salesChannel 은 객체({name,type}) 또는 문자열로 올 수 있다. */
function formatChannel(c: unknown): string {
  if (!c) return '-';

  let name: unknown = c;
  if (typeof c === 'object') {
    const o = c as Record<string, unknown>;
    name = typeof o.name === 'string' ? o.name : o.type;
  }

  if (typeof name !== 'string') return '-';

  const label = siteLabel(name);
  return label === name ? '채널 확인 필요' : label;
}

function orderResultSummary(
  order: SalesOrderDto,
  selectedOrderId: string | null
) {
  const orderNo = formatCustomerOrderNo(
    order.displayOrderNo,
    order.orderDate ? String(order.orderDate) : undefined,
    order.channelOrderId
  );
  const address = parseAddress(order.shippingAddress);
  const orderDate = order.orderDate ? new Date(order.orderDate) : null;
  const firstProduct = order.lines?.find(
    (line) => line.productName
  )?.productName;
  const totalQuantity = order.lines?.reduce(
    (sum, line) => sum + (line.quantity ?? 0),
    0
  );

  return {
    orderNo,
    address,
    orderDate,
    firstProduct,
    totalQuantity,
    selected: order.id === selectedOrderId,
  };
}

const SEARCH_TYPES: Array<{ value: OrderKeywordType; label: string }> = [
  { value: 'all', label: '통합검색' },
  { value: 'orderNo', label: '주문번호' },
  { value: 'receiver', label: '받는 분' },
  { value: 'phone', label: '연락처' },
  { value: 'product', label: '상품명' },
  { value: 'trackingNo', label: '현재 송장번호' },
];
const SECONDARY_SEARCH_TYPES: Array<{
  value: OrderSecondaryKeywordType;
  label: string;
}> = [
  { value: 'orderNo', label: '주문번호' },
  { value: 'product', label: '상품명' },
  { value: 'trackingNo', label: '현재 송장번호' },
];
const DATE_PRESETS: Array<{ value: CsDatePreset; label: string }> = [
  { value: 'today', label: '오늘' },
  { value: 'yesterday', label: '어제' },
  { value: 'week', label: '일주일' },
  { value: 'month', label: '최근 30일' },
];
const RESULT_PAGE_SIZES = [10, 20, 30, 50] as const;
const SALES_ORDER_STATUS_OPTIONS: SalesOrderStatus[] = [
  'pending',
  'confirmed',
  'shipped',
  'cancelled',
];
const DATE_ACTION_CLASS =
  'h-9 rounded-md border border-gray-300 px-3 text-sm text-gray-800 focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2';
const SEARCH_SELECT_CLASS =
  'h-9 rounded-md border border-gray-300 bg-white px-2 text-sm text-gray-900 focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2';
const SEARCH_INPUT_CLASS =
  'h-9 rounded-md border border-gray-300 px-3 text-sm text-gray-900 focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2';

function completeOrderNumber(keyword: string, type: OrderKeywordType): boolean {
  const dated = /^\d{8}[-_ ]\d{1,20}$/.test(keyword);
  const marked = /^#[1-9]\d{3,19}$/.test(keyword);
  const channel = /^(?=.*[a-zA-Z])(?=.*\d)[a-zA-Z0-9:_-]{8,}$/.test(keyword);

  if (type === 'orderNo') {
    // 고객 표시 번호는 #3900·3900처럼 네 자리도 있다. 짧은 부분 입력은 기본 조건을 유지한다.
    return dated || marked || /^[1-9]\d{3,19}$/.test(keyword) || channel;
  }

  // 통합검색의 짧은 숫자와 0으로 시작하는 연락처는 주문번호로 단정하지 않는다.
  return dated || marked || /^[1-9]\d{7,19}$/.test(keyword) || channel;
}

const ORDER_DATE_FORMAT = new Intl.DateTimeFormat('ko-KR', {
  timeZone: 'Asia/Seoul',
  dateStyle: 'medium',
});
const ORDER_DATE_TIME_FORMAT = new Intl.DateTimeFormat('ko-KR', {
  timeZone: 'Asia/Seoul',
  dateStyle: 'medium',
  timeStyle: 'short',
});

function formatOrderDateTime(value?: string | Date | null): string {
  if (!value) return '-';

  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? '-'
    : ORDER_DATE_TIME_FORMAT.format(date);
}

function focusAndScrollTo(target: HTMLElement | null): void {
  if (!target) return;

  target.focus({ preventScroll: true });
  target.scrollIntoView({
    block: 'start',
    behavior: window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
      ? 'instant'
      : 'smooth',
  });
}

export function CsOrderSearch({
  management = false,
  resultPath,
  rightContent,
}: {
  management?: boolean;
  resultPath?: '/cs' | '/cs/management';
  rightContent?: ReactNode;
}) {
  const searchParams = useSearchParams();
  const selectedOrderId = searchParams.get('orderId');
  const selectedLineId = searchParams.get('lineId');
  const keywordRef = useRef<HTMLInputElement>(null);
  const secondaryKeywordRef = useRef<HTMLInputElement>(null);
  const startDateRef = useRef<HTMLInputElement>(null);
  const endDateRef = useRef<HTMLInputElement>(null);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [formError, setFormError] = useState<{
    field: 'keyword' | 'secondaryKeyword' | 'startDate' | 'endDate';
    message: string;
  } | null>(null);
  const [appliedError, setAppliedError] = useState<string | null>(null);
  const {
    keywordType,
    setKeywordType,
    keyword,
    setKeyword,
    secondaryKeywordType,
    setSecondaryKeywordType,
    secondaryKeyword,
    setSecondaryKeyword,
    secondaryEnabled,
    setSecondaryEnabled,
    channel,
    setChannel,
    status,
    setStatus,
    startDate,
    setStartDate,
    endDate,
    setEndDate,
    defaultUnshipped,
    setDefaultUnshipped,
    defaultMissingWaybill,
    setDefaultMissingWaybill,
    defaultWeek,
    setDefaultWeek,
    search,
    setSearch,
    page,
    setPage,
    pageSize,
    setPageSize,
  } = useCsSearchState(management);
  const trimmedKeyword = keyword.trim();
  const trimmedSecondaryKeyword =
    management && secondaryEnabled ? secondaryKeyword.trim() : '';
  const bypassDefaults =
    management &&
    Boolean(trimmedKeyword) &&
    (keywordType === 'trackingNo' ||
      ((keywordType === 'orderNo' || keywordType === 'all') &&
        completeOrderNumber(trimmedKeyword, keywordType)));
  const effectiveRange =
    startDate && endDate
      ? { startDate, endDate }
      : defaultWeek && !bypassDefaults
        ? csOrderDateRange('week')
        : null;
  const rangeDays = effectiveRange
    ? (Date.parse(effectiveRange.endDate) -
        Date.parse(effectiveRange.startDate)) /
      86_400_000
    : NaN;
  const shortKeywordBlocked = Boolean(
    management &&
    trimmedKeyword &&
    (trimmedKeyword.length < 2 ||
      (trimmedKeyword.length < 3 &&
        (!Number.isFinite(rangeDays) || rangeDays > 30 || rangeDays < 0)))
  );
  const dateOnlyTooBroad = Boolean(
    management &&
    !trimmedKeyword &&
    !trimmedSecondaryKeyword &&
    startDate &&
    endDate &&
    (!Number.isFinite(rangeDays) || rangeDays > 30 || rangeDays < 0)
  );

  function showFormError(
    field: 'keyword' | 'secondaryKeyword' | 'startDate' | 'endDate',
    message: string
  ) {
    setFormError({ field, message });
    if (field !== 'keyword') setAdvancedOpen(true);

    const target =
      field === 'keyword'
        ? keywordRef
        : field === 'secondaryKeyword'
          ? secondaryKeywordRef
          : field === 'startDate'
            ? startDateRef
            : endDateRef;
    if (field === 'keyword' || advancedOpen) target.current?.focus();
  }

  useEffect(() => {
    if (!advancedOpen || !formError || formError.field === 'keyword') return;

    const target =
      formError.field === 'secondaryKeyword'
        ? secondaryKeywordRef
        : formError.field === 'startDate'
          ? startDateRef
          : endDateRef;
    target.current?.focus();
  }, [advancedOpen, formError]);

  type SearchCriteria = NonNullable<typeof search>;

  function searchError(criteria: SearchCriteria): {
    field: 'keyword' | 'secondaryKeyword' | 'startDate' | 'endDate';
    message: string;
  } | null {
    const primary = criteria.keyword?.trim() ?? '';
    const secondary = criteria.secondaryKeyword?.trim() ?? '';
    const start = criteria.startDate;
    const end = criteria.endDate;

    if (!primary && !secondary && (!management || !start || !end)) {
      if (management && start && !end) {
        return {
          field: 'endDate',
          message: '주문일 끝을 선택하거나 검색어를 입력해 주세요.',
        };
      }
      if (management && end && !start) {
        return {
          field: 'startDate',
          message: '주문일 시작을 선택하거나 검색어를 입력해 주세요.',
        };
      }

      return {
        field: 'keyword',
        message: management
          ? '검색어 또는 주문일 시작·끝을 입력해 주세요.'
          : '검색어를 입력해 주세요.',
      };
    }
    if (start && end && start > end) {
      return {
        field: 'endDate',
        message: '주문일 끝은 시작보다 빠를 수 없습니다.',
      };
    }

    const days =
      start && end ? (Date.parse(end) - Date.parse(start)) / 86_400_000 : NaN;
    const shortBlocked = (value: string) =>
      value.length === 1 ||
      (value.length === 2 && (!Number.isFinite(days) || days > 30 || days < 0));

    if (management && primary && shortBlocked(primary)) {
      return {
        field: 'keyword',
        message:
          '1글자는 검색할 수 없습니다. 2글자는 31일 이내 주문일을 선택해 주세요.',
      };
    }
    if (management && secondary && shortBlocked(secondary)) {
      return {
        field: 'secondaryKeyword',
        message:
          '추가 검색어 1글자는 검색할 수 없습니다. 2글자는 31일 이내 주문일을 선택해 주세요.',
      };
    }
    if (
      management &&
      !primary &&
      !secondary &&
      (!Number.isFinite(days) || days > 30 || days < 0)
    ) {
      return {
        field: 'endDate',
        message: '날짜만 검색할 때는 31일 이내로 좁혀 주세요.',
      };
    }

    return null;
  }

  function applySearch(
    criteria: SearchCriteria,
    source: 'form' | 'chip' = 'form'
  ): boolean {
    const error = searchError(criteria);

    if (error) {
      if (source === 'chip') {
        setAppliedError(error.message);
        setFormError(null);
      } else {
        setAppliedError(null);
        showFormError(error.field, error.message);
      }
      return false;
    }

    setAppliedError(null);
    setFormError(null);
    setPage(0);
    setSearch(criteria);
    return true;
  }

  const results = useQuery({
    queryKey: ['cs', 'order-search', search, page, pageSize],
    queryFn: async () => {
      const query = {
        keyword: search?.keyword,
        keywordType: search?.type,
        ...(search?.secondaryKeyword
          ? {
              secondaryKeyword: search.secondaryKeyword,
              secondaryKeywordType: search.secondaryType,
            }
          : {}),
        ...(search?.channel ? { channels: [search.channel] } : {}),
        ...(search?.status ? { status: search.status } : {}),
        ...(search?.startDate ? { startDate: search.startDate } : {}),
        ...(search?.endDate ? { endDate: search.endDate } : {}),
        ...(search?.unshippedOnly ? { unshippedOnly: true } : {}),
        ...(search?.missingWaybillOnly ? { missingWaybillOnly: true } : {}),
        ...(search?.exactOrderNoFirst ? { csExactOrderNoFirst: true } : {}),
        limit: pageSize,
        offset: page * pageSize,
        ...(management ? { include: 'work' } : {}),
      };

      try {
        return await orders.salesOrders.searchSalesOrders(query);
      } catch (error) {
        if (
          !management ||
          (error instanceof CustomError &&
            error.statusCode >= 400 &&
            error.statusCode < 500)
        ) {
          throw error;
        }

        // 상자 부가 조회만 실패한 경우에도 주문을 찾아 상담을 계속할 수 있다.
        const ordersOnly = await orders.salesOrders.searchSalesOrders({
          ...query,
          include: undefined,
        });
        return { ...ordersOnly, workReadError: true };
      }
    },
    enabled: search !== null,
    ...(management ? { retry: false } : {}),
  });
  const personalSearchForbidden =
    (search?.type === 'receiver' || search?.type === 'phone') &&
    results.error instanceof CustomError &&
    results.error.statusCode === 403;
  const personalSkipped =
    search?.type === 'all' && results.data?.keywordScope === 'order-product';
  const caseCountGate = useReadGate(['cs.inquiry.read']);
  const resultIds = results.data?.data.map((order) => order.id) ?? [];
  const caseCounts = useQuery({
    queryKey: ['cs', 'order-case-counts', resultIds, results.dataUpdatedAt],
    queryFn: () => orders.salesOrders.csCaseCounts(resultIds),
    enabled:
      management &&
      caseCountGate.enabled &&
      resultIds.length > 0 &&
      !results.isError,
    retry: false,
  });
  const caseCountState = caseCountGate.failed
    ? 'failed'
    : caseCountGate.hiddenReason
      ? 'forbidden'
      : caseCounts.isError
        ? caseCounts.error instanceof CustomError &&
          caseCounts.error.statusCode === 403
          ? 'forbidden'
          : 'failed'
        : caseCounts.data
          ? 'ready'
          : 'pending';
  const worksByOrder = new Map(
    results.data?.works?.map((work) => [work.salesOrderId, work]) ?? []
  );

  const appliedChips = search
    ? [
        search.keyword && {
          key: 'keyword',
          label: `${SEARCH_TYPES.find((type) => type.value === search.type)?.label ?? '검색어'}: ${search.keyword}`,
        },
        search.secondaryKeyword && {
          key: 'secondaryKeyword',
          label: `추가 검색어: ${search.secondaryKeyword}`,
        },
        search.channel && {
          key: 'channel',
          label: `판매처: ${SALES_CHANNEL_SITE_OPTIONS.find((site) => site.value === search.channel)?.label ?? search.channel}`,
        },
        search.status && {
          key: 'status',
          label: `판매주문 상태: ${salesOrderStatusLabel(search.status)}`,
        },
        (search.startDate || search.endDate) && {
          key: 'date',
          label: search.defaultWeek
            ? '최근 7일'
            : search.startDate && search.endDate
              ? `주문일: ${search.startDate}~${search.endDate}`
              : search.startDate
                ? `주문일: ${search.startDate}부터`
                : `주문일: ${search.endDate}까지`,
        },
        search.unshippedOnly && { key: 'unshippedOnly', label: '미발송' },
        search.missingWaybillOnly && {
          key: 'missingWaybillOnly',
          label: '송장 미입력',
        },
      ].filter((chip): chip is { key: string; label: string } => Boolean(chip))
    : [];

  function removeAppliedChip(key: string) {
    if (!search) return;

    const next = { ...search };

    if (key === 'keyword') {
      next.keyword = undefined;
      next.type = undefined;
      next.exactOrderNoFirst = false;
    } else if (key === 'secondaryKeyword') {
      next.secondaryKeyword = undefined;
      next.secondaryType = undefined;
    } else if (key === 'channel') {
      next.channel = undefined;
    } else if (key === 'status') {
      next.status = undefined;
    } else if (key === 'date') {
      next.startDate = undefined;
      next.endDate = undefined;
      next.defaultWeek = false;
    } else if (key === 'unshippedOnly') {
      next.unshippedOnly = false;
    } else if (key === 'missingWaybillOnly') {
      next.missingWaybillOnly = false;
    }

    if (!applySearch(next, 'chip')) return;

    if (key === 'keyword') setKeyword('');
    if (key === 'secondaryKeyword') setSecondaryKeyword('');
    if (key === 'channel') setChannel('');
    if (key === 'status') setStatus('');
    if (key === 'date') {
      setStartDate('');
      setEndDate('');
      setDefaultWeek(false);
    }
    if (key === 'unshippedOnly') setDefaultUnshipped(false);
    if (key === 'missingWaybillOnly') setDefaultMissingWaybill(false);
  }

  const broadenToMonth = Boolean(
    search?.defaultWeek &&
    ((!search.keyword && !search.secondaryKeyword) ||
      search.keyword?.length === 2 ||
      search.secondaryKeyword?.length === 2)
  );

  function relaxDefaultFilters() {
    if (!search) return;

    const range = broadenToMonth ? csOrderDateRange('month') : null;
    const next = {
      ...search,
      startDate:
        range?.startDate ?? (search.defaultWeek ? undefined : search.startDate),
      endDate:
        range?.endDate ?? (search.defaultWeek ? undefined : search.endDate),
      defaultWeek: false,
      // 기간만 넓힐 때는 미발송·송장 미입력을 그대로 둔다.
      unshippedOnly: range ? search.unshippedOnly : false,
      missingWaybillOnly: range ? search.missingWaybillOnly : false,
    };

    if (!applySearch(next, 'chip')) return;

    setDefaultWeek(false);
    if (!range) {
      setDefaultUnshipped(false);
      setDefaultMissingWaybill(false);
    }
    if (range) {
      setStartDate(range.startDate);
      setEndDate(range.endDate);
    } else if (search.defaultWeek) {
      setStartDate('');
      setEndDate('');
    }
  }

  return (
    <section
      className={
        management
          ? 'grid min-w-0 items-start gap-4 lg:grid-cols-[minmax(14rem,16rem)_minmax(0,1fr)] xl:grid-cols-[minmax(15rem,17rem)_minmax(0,1fr)]'
          : 'scroll-mt-20 rounded-md border border-gray-200 bg-white p-4'
      }
      aria-label={management ? '주문 검색과 결과' : '주문 찾기'}
    >
      <div
        id={management ? 'cs-order-search' : undefined}
        role={management ? 'region' : undefined}
        aria-label={management ? '주문 찾기' : undefined}
        tabIndex={management ? -1 : undefined}
        className={
          management
            ? 'col-span-full scroll-mt-20 rounded-md border border-gray-200 bg-white p-4'
            : 'contents'
        }
      >
        <h2 className="mb-3 text-sm font-semibold text-gray-700">주문 찾기</h2>
        <form
          noValidate
          className="flex flex-wrap items-end gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            const trimmed = keyword.trim();
            const secondary = trimmedSecondaryKeyword;

            const defaultRange =
              management && defaultWeek && !bypassDefaults
                ? csOrderDateRange('week')
                : null;

            applySearch({
              type: trimmed ? keywordType : undefined,
              keyword: trimmed || undefined,
              secondaryType: secondary ? secondaryKeywordType : undefined,
              secondaryKeyword: secondary || undefined,
              channel: management && channel ? channel : undefined,
              status: management && status ? status : undefined,
              startDate: management
                ? startDate || defaultRange?.startDate
                : undefined,
              endDate: management
                ? endDate || defaultRange?.endDate
                : undefined,
              defaultWeek: Boolean(defaultRange),
              unshippedOnly: management && !bypassDefaults && defaultUnshipped,
              missingWaybillOnly:
                management && !bypassDefaults && defaultMissingWaybill,
              exactOrderNoFirst:
                management &&
                Boolean(trimmed) &&
                (keywordType === 'orderNo' ||
                  (keywordType === 'all' && /\d/.test(trimmed))),
            });
          }}
        >
          <label className="flex flex-col gap-1 text-xs text-gray-600">
            찾을 기준
            <select
              name="keywordType"
              autoComplete="off"
              className={SEARCH_SELECT_CLASS}
              value={keywordType}
              onChange={(event) =>
                setKeywordType(event.target.value as OrderKeywordType)
              }
            >
              {SEARCH_TYPES.map((type) => (
                <option key={type.value} value={type.value}>
                  {type.label}
                </option>
              ))}
            </select>
          </label>
          <label className="flex min-w-52 flex-1 flex-col gap-1 text-xs text-gray-600">
            검색어
            <input
              ref={keywordRef}
              aria-label="검색어"
              name="keyword"
              autoComplete="off"
              className={SEARCH_INPUT_CLASS}
              value={keyword}
              aria-invalid={formError?.field === 'keyword'}
              aria-describedby={
                formError?.field === 'keyword'
                  ? 'cs-search-keyword-error'
                  : undefined
              }
              onChange={(event) => {
                setKeyword(event.target.value);
                setFormError(null);
              }}
              placeholder="주문번호, 받는 분 또는 연락처…"
            />
            {formError?.field === 'keyword' && (
              <span
                id="cs-search-keyword-error"
                role="alert"
                className="text-red-700"
              >
                {formError.message}
              </span>
            )}
          </label>
          <button
            type="submit"
            className="h-9 rounded-md bg-primary px-4 text-sm text-white focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2"
          >
            찾기
          </button>
          {management && (
            <>
              {DATE_PRESETS.map((preset) => (
                <button
                  key={preset.value}
                  type="button"
                  className={DATE_ACTION_CLASS}
                  onClick={() => {
                    const range = csOrderDateRange(preset.value);
                    setStartDate(range.startDate);
                    setEndDate(range.endDate);
                    setDefaultWeek(false);
                    setFormError(null);
                  }}
                >
                  {preset.label}
                </button>
              ))}
              <button
                type="button"
                className={DATE_ACTION_CLASS}
                onClick={() => {
                  setStartDate('');
                  setEndDate('');
                  setDefaultWeek(false);
                }}
              >
                기간 해제
              </button>
            </>
          )}
          {management && (
            <button
              type="button"
              className={DATE_ACTION_CLASS}
              aria-expanded={advancedOpen}
              aria-controls="cs-search-advanced"
              onClick={() => setAdvancedOpen((open) => !open)}
            >
              조건 더보기
            </button>
          )}
          {management && (
            <div
              id="cs-search-advanced"
              className={`w-full flex-wrap items-end gap-3 rounded-md border border-gray-300 bg-white p-4 ${advancedOpen ? 'flex' : 'hidden'}`}
            >
              {management && (
                <>
                  <label className="flex flex-col gap-1 text-xs text-gray-600">
                    판매처
                    <select
                      name="salesChannel"
                      autoComplete="off"
                      className={SEARCH_SELECT_CLASS}
                      value={channel}
                      onChange={(event) =>
                        setChannel(event.target.value as SalesChannelSite | '')
                      }
                    >
                      <option value="">전체 판매처</option>
                      {SALES_CHANNEL_SITE_OPTIONS.map((site) => (
                        <option key={site.value} value={site.value}>
                          {site.label}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="flex flex-col gap-1 text-xs text-gray-600">
                    판매주문 상태
                    <select
                      name="salesOrderStatus"
                      autoComplete="off"
                      className={SEARCH_SELECT_CLASS}
                      value={status}
                      onChange={(event) =>
                        setStatus(event.target.value as SalesOrderStatus | '')
                      }
                    >
                      <option value="">전체 상태</option>
                      {SALES_ORDER_STATUS_OPTIONS.map((value) => (
                        <option key={value} value={value}>
                          {salesOrderStatusLabel(value)}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="flex flex-col gap-1 text-xs text-gray-600">
                    주문일 시작 (선택)
                    <input
                      ref={startDateRef}
                      type="date"
                      aria-label="주문일 시작 (선택)"
                      name="orderStartDate"
                      autoComplete="off"
                      className="h-9 rounded-md border border-gray-300 bg-white px-2 text-sm text-gray-900 focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2"
                      value={startDate}
                      aria-invalid={formError?.field === 'startDate'}
                      aria-describedby={
                        formError?.field === 'startDate'
                          ? 'cs-search-start-error'
                          : undefined
                      }
                      max={endDate || undefined}
                      onChange={(event) => {
                        setStartDate(event.target.value);
                        setDefaultWeek(false);
                        setFormError(null);
                      }}
                    />
                    {formError?.field === 'startDate' && (
                      <span
                        id="cs-search-start-error"
                        role="alert"
                        className="text-red-700"
                      >
                        {formError.message}
                      </span>
                    )}
                  </label>
                  <label className="flex flex-col gap-1 text-xs text-gray-600">
                    주문일 끝 (선택)
                    <input
                      ref={endDateRef}
                      type="date"
                      aria-label="주문일 끝 (선택)"
                      name="orderEndDate"
                      autoComplete="off"
                      className="h-9 rounded-md border border-gray-300 bg-white px-2 text-sm text-gray-900 focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2"
                      value={endDate}
                      aria-invalid={formError?.field === 'endDate'}
                      aria-describedby={
                        formError?.field === 'endDate'
                          ? 'cs-search-end-error'
                          : undefined
                      }
                      min={startDate || undefined}
                      onChange={(event) => {
                        setEndDate(event.target.value);
                        setDefaultWeek(false);
                        setFormError(null);
                      }}
                    />
                    {formError?.field === 'endDate' && (
                      <span
                        id="cs-search-end-error"
                        role="alert"
                        className="text-red-700"
                      >
                        {formError.message}
                      </span>
                    )}
                  </label>
                </>
              )}
              {management && (
                <div className="w-full rounded-md border border-gray-200 p-3">
                  <label className="flex items-center gap-2 text-sm font-medium text-gray-700">
                    <input
                      type="checkbox"
                      name="secondaryEnabled"
                      checked={secondaryEnabled}
                      onChange={(event) => {
                        setSecondaryEnabled(event.target.checked);
                        setFormError(null);
                      }}
                    />
                    자세히 찾기
                  </label>
                  {secondaryEnabled && (
                    <div className="mt-3 flex flex-wrap items-end gap-2">
                      <label className="flex flex-col gap-1 text-xs text-gray-600">
                        추가 검색 기준
                        <select
                          name="secondaryKeywordType"
                          autoComplete="off"
                          className={SEARCH_SELECT_CLASS}
                          value={secondaryKeywordType}
                          onChange={(event) => {
                            setSecondaryKeywordType(
                              event.target.value as OrderSecondaryKeywordType
                            );
                            setFormError(null);
                          }}
                        >
                          {SECONDARY_SEARCH_TYPES.map((type) => (
                            <option key={type.value} value={type.value}>
                              {type.label}
                            </option>
                          ))}
                        </select>
                      </label>
                      <div className="flex min-w-52 flex-1 flex-col gap-1 text-xs text-gray-600">
                        <label htmlFor="cs-search-secondary-keyword">
                          추가 검색어
                        </label>
                        <input
                          ref={secondaryKeywordRef}
                          id="cs-search-secondary-keyword"
                          name="secondaryKeyword"
                          autoComplete="off"
                          maxLength={128}
                          className={SEARCH_INPUT_CLASS}
                          value={secondaryKeyword}
                          aria-invalid={formError?.field === 'secondaryKeyword'}
                          aria-describedby={
                            formError?.field === 'secondaryKeyword'
                              ? 'cs-search-secondary-error'
                              : undefined
                          }
                          onChange={(event) => {
                            setSecondaryKeyword(event.target.value);
                            setFormError(null);
                          }}
                        />
                        {formError?.field === 'secondaryKeyword' && (
                          <span
                            id="cs-search-secondary-error"
                            role="alert"
                            className="text-red-700"
                          >
                            {formError.message}
                          </span>
                        )}
                      </div>
                    </div>
                  )}
                  {secondaryEnabled && (
                    <p className="mt-2 text-xs text-gray-600">
                      두 검색어를 모두 입력하면 두 조건에 맞는 주문만 찾습니다.
                    </p>
                  )}
                </div>
              )}
            </div>
          )}
        </form>

        {management && !search && !bypassDefaults && (
          <div
            className="mt-3 flex flex-wrap items-center gap-2"
            aria-label="다음 찾기 기본 조건"
          >
            <span className="text-xs text-gray-600">다음 찾기 기본 조건</span>
            {defaultUnshipped && (
              <button
                type="button"
                className="rounded-full border border-gray-300 bg-gray-50 px-2 py-1 text-xs text-gray-800"
                onClick={() => setDefaultUnshipped(false)}
              >
                미발송 ×
              </button>
            )}
            {defaultMissingWaybill && (
              <button
                type="button"
                className="rounded-full border border-gray-300 bg-gray-50 px-2 py-1 text-xs text-gray-800"
                onClick={() => setDefaultMissingWaybill(false)}
              >
                송장 미입력 ×
              </button>
            )}
            {defaultWeek && (
              <button
                type="button"
                className="rounded-full border border-gray-300 bg-gray-50 px-2 py-1 text-xs text-gray-800"
                onClick={() => setDefaultWeek(false)}
              >
                최근 7일 ×
              </button>
            )}
          </div>
        )}

        {management && (
          <p className="mt-2 text-sm text-gray-600">
            통합검색은 주문번호·받는 분·연락처·상품명에서 찾습니다. 송장번호는
            현재 유효한 번호만 정확히 찾고, 주소 검색은 아직 지원하지 않습니다.
            판매주문 상태는 출고·배송 단계와 다릅니다. 기본 조건은 결과 위에서
            하나씩 해제할 수 있습니다.
          </p>
        )}
        {management && appliedChips.length > 0 && (
          <div
            className="mt-3 flex flex-wrap items-center gap-2"
            aria-label="걸린 조건"
          >
            <span className="text-xs text-gray-600">걸린 조건</span>
            {appliedChips.map((chip) => (
              <button
                key={chip.key}
                type="button"
                aria-label={`${chip.label} 조건 해제`}
                className="rounded-full border border-gray-300 bg-gray-50 px-2 py-1 text-xs text-gray-800 focus-visible:ring-2 focus-visible:ring-primary"
                onClick={() => removeAppliedChip(chip.key)}
              >
                {chip.label} ×
              </button>
            ))}
          </div>
        )}
        {management && appliedError && (
          <p role="alert" className="mt-2 text-sm text-red-700">
            {appliedError}
          </p>
        )}
        {shortKeywordBlocked && formError?.field !== 'keyword' && (
          <p className="mt-2 text-sm text-amber-900">
            1글자 검색은 지원하지 않습니다. 2글자는 주문일을 31일 이내로
            지정하거나, 3글자 이상 입력해 주세요.
          </p>
        )}
        {dateOnlyTooBroad && (
          <p className="mt-2 text-sm text-amber-900">
            날짜만으로 찾을 때는 주문일 범위를 31일 이내로 좁혀 주세요.
          </p>
        )}
      </div>

      <div
        className={
          management
            ? 'min-w-0 rounded-md border border-gray-200 bg-white p-4 lg:sticky lg:top-16 lg:max-h-[calc(100vh-5rem)] lg:overflow-y-auto'
            : 'contents'
        }
      >
        <div
          className="mt-3 flex flex-wrap items-center justify-between gap-2"
          aria-live="polite"
          aria-atomic="true"
        >
          {results.isPending && search && (
            <p className="text-sm text-gray-500">주문을 찾는 중…</p>
          )}
          {results.data && !results.isError && (
            <p className="text-sm text-gray-600">
              검색 결과 {results.data.total.toLocaleString('ko-KR')}건
            </p>
          )}
          <SearchScopeNotice
            active={
              personalSkipped &&
              !results.isError &&
              (results.data?.data.length ?? 0) > 0
            }
            keyword={search?.keyword}
            scope={results.data?.keywordScope}
          />
          {management && search && (
            <label className="flex items-center gap-2 text-sm text-gray-700">
              표시 건수
              <select
                className={SEARCH_SELECT_CLASS}
                value={pageSize}
                onChange={(event) => {
                  setPage(0);
                  setPageSize(Number(event.target.value));
                }}
              >
                {RESULT_PAGE_SIZES.map((size) => (
                  <option key={size} value={size}>
                    {size}건
                  </option>
                ))}
              </select>
            </label>
          )}
        </div>
        {results.isError && personalSearchForbidden && (
          <p role="alert" className="mt-3 text-sm text-red-700">
            받는 분·연락처로 찾으려면 개인정보 보기 권한이 필요해요. 주문번호나
            상품명으로 찾아 주세요.
          </p>
        )}
        {results.isError && !personalSearchForbidden && (
          <div
            role="alert"
            className="mt-3 flex items-center gap-2 text-sm text-red-700"
          >
            주문을 찾지 못했어요.
            <button
              type="button"
              className="underline focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2"
              onClick={() => void results.refetch()}
            >
              다시 시도
            </button>
          </div>
        )}
        {results.data && !results.isError && (
          <div
            id={management ? 'cs-order-search-results' : undefined}
            role={management ? 'region' : undefined}
            aria-label={management ? '검색 결과' : undefined}
            tabIndex={management ? -1 : undefined}
            className="mt-3 scroll-mt-20 space-y-2 text-sm"
          >
            {results.data.data.length === 0 && (
              <div className="space-y-2">
                <p className="text-gray-500">
                  {search?.defaultWeek ||
                  search?.unshippedOnly ||
                  search?.missingWaybillOnly
                    ? '기본 조건에 맞는 주문이 없어요.'
                    : '맞는 주문이 없어요.'}
                </p>
                {personalSkipped && (
                  <p className="text-gray-700">
                    받는 분·연락처로는 찾지 않았어요. 개인정보 보기 권한이
                    필요해요.
                  </p>
                )}
                {(search?.defaultWeek ||
                  search?.unshippedOnly ||
                  search?.missingWaybillOnly) && (
                  <button
                    type="button"
                    className="rounded-md border border-gray-300 px-3 py-1 text-primary focus-visible:ring-2 focus-visible:ring-primary"
                    onClick={relaxDefaultFilters}
                  >
                    {broadenToMonth
                      ? '최근 30일로 다시 찾기'
                      : '기본 조건 빼고 다시 찾기'}
                  </button>
                )}
              </div>
            )}
            {management && (
              <p className="text-xs text-gray-500">
                줄·수량은 현재 주문에 저장된 상품 줄과 수량의 합계입니다.
                취소·출고 수량은 차감하지 않습니다.
              </p>
            )}
            {management ? (
              <ul
                className="divide-y divide-gray-100 rounded-md border border-gray-200"
                aria-label="CS 주문 검색 결과"
              >
                {results.data.data.map((order: SalesOrderDto) => {
                  const {
                    orderNo,
                    address,
                    orderDate,
                    firstProduct,
                    totalQuantity,
                    selected,
                  } = orderResultSummary(order, selectedOrderId);

                  return (
                    <li key={order.id}>
                      <Link
                        href={`${resultPath ?? '/cs/management'}?orderId=${encodeURIComponent(order.id)}&orderNo=${encodeURIComponent(orderNo)}${selected && selectedLineId ? `&lineId=${encodeURIComponent(selectedLineId)}` : ''}`}
                        aria-current={selected ? 'true' : undefined}
                        className={`block min-w-0 border-l-4 p-3 text-sm hover:bg-gray-50 focus-visible:ring-2 focus-visible:ring-primary ${selected ? 'border-primary bg-blue-50' : 'border-transparent'}`}
                      >
                        <span className="flex min-w-0 items-start justify-between gap-2">
                          <span className="min-w-0 break-all font-medium text-primary">
                            {orderNo}
                          </span>
                          <span className="shrink-0 text-gray-600">
                            {salesOrderStatusLabel(order.status)}
                          </span>
                        </span>
                        <span className="mt-1 block min-w-0 truncate text-gray-700">
                          {firstProduct ?? '상품명 확인 필요'} ·{' '}
                          {order.lines?.length ?? 0}줄 / {totalQuantity ?? 0}개
                        </span>
                        <span className="mt-1 block min-w-0 truncate text-xs text-gray-600">
                          {address.recipient ?? order.customerName ?? '-'} ·{' '}
                          {address.phone ?? order.customerPhone ?? '-'} ·{' '}
                          {formatChannel(order.salesChannel)}
                        </span>
                        <span className="mt-1 block text-xs text-gray-500">
                          {orderDate && !Number.isNaN(orderDate.getTime())
                            ? ORDER_DATE_FORMAT.format(orderDate)
                            : '주문일 확인 필요'}{' '}
                          · {formatWon(order.totalAmount)}
                        </span>
                      </Link>
                      <CsSearchWorkSummary
                        work={worksByOrder.get(order.id)}
                        workState={
                          results.data?.workReadError ? 'failed' : 'ready'
                        }
                        csCount={
                          caseCounts.data
                            ? (caseCounts.data.counts[order.id] ?? 0)
                            : undefined
                        }
                        csCountState={caseCountState}
                      />
                    </li>
                  );
                })}
              </ul>
            ) : (
              <ul className="divide-y divide-gray-100 rounded-md border border-gray-200">
                {results.data.data.map((order: SalesOrderDto) => {
                  const {
                    orderNo,
                    address,
                    orderDate,
                    firstProduct,
                    totalQuantity,
                    selected,
                  } = orderResultSummary(order, selectedOrderId);
                  return (
                    <li key={order.id}>
                      <Link
                        href={`${resultPath ?? (management ? '/cs/management' : '/cs')}?orderId=${encodeURIComponent(order.id)}&orderNo=${encodeURIComponent(orderNo)}${selected && selectedLineId ? `&lineId=${encodeURIComponent(selectedLineId)}` : ''}`}
                        aria-current={selected ? 'true' : undefined}
                        className={`flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 border-l-4 p-3 hover:bg-gray-50 focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 ${selected ? 'border-primary bg-blue-50' : 'border-transparent'}`}
                      >
                        <span className="min-w-0 break-all font-medium text-primary">
                          {orderNo}
                        </span>
                        {orderDate && !Number.isNaN(orderDate.getTime()) && (
                          <time
                            dateTime={orderDate.toISOString()}
                            className="text-gray-600"
                          >
                            {ORDER_DATE_FORMAT.format(orderDate)}
                          </time>
                        )}
                        <span className="text-gray-600">
                          {salesOrderStatusLabel(order.status)}
                        </span>
                        <span className="min-w-0 break-all">
                          {address.recipient ??
                            order.customerName ??
                            '받는 분 없음'}
                        </span>
                        <span className="min-w-0 break-all text-gray-600">
                          {address.phone ?? order.customerPhone ?? ''}
                        </span>
                        <span className="ml-auto text-gray-500">
                          {formatChannel(order.salesChannel)}
                        </span>
                        {order.lines?.length > 0 && (
                          <span
                            className="w-full min-w-0 truncate text-gray-600"
                            title={firstProduct ?? undefined}
                          >
                            {firstProduct ?? '상품명 확인 필요'} ·{' '}
                            {order.lines.length}줄 · {totalQuantity ?? 0}개
                          </span>
                        )}
                      </Link>
                    </li>
                  );
                })}
              </ul>
            )}
            {results.data.total > pageSize && (
              <div className="flex items-center justify-end gap-3">
                <button
                  type="button"
                  className="underline focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 disabled:text-gray-400"
                  disabled={page === 0}
                  onClick={() => setPage(page - 1)}
                >
                  이전
                </button>
                <span>{page + 1}쪽</span>
                <button
                  type="button"
                  className="underline focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 disabled:text-gray-400"
                  disabled={(page + 1) * pageSize >= results.data.total}
                  onClick={() => setPage(page + 1)}
                >
                  다음
                </button>
              </div>
            )}
          </div>
        )}
      </div>
      {management && <div className="min-w-0">{rightContent}</div>}
    </section>
  );
}

function Field({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <span className="text-xs text-gray-500">{label}</span>
      <span className="min-w-0 break-words text-sm font-medium text-gray-900">
        {value ?? '-'}
      </span>
    </div>
  );
}

function CsContactSection({
  order,
  management,
  initialDraft,
  userId,
  userLookupPending,
  userLookupFailed,
  onRetryUserLookup,
  canUpdateDraft,
  setDraft,
  refreshDraft,
  draftRevision,
  onRefresh,
  intakeRequest,
  onIntakeRequestHandled,
  requestedCaseId,
}: {
  order: SalesOrderDto;
  management: boolean;
  initialDraft: CsDraft;
  userId?: string;
  userLookupPending?: boolean;
  userLookupFailed?: boolean;
  onRetryUserLookup?: () => void;
  canUpdateDraft: () => boolean;
  setDraft: SetCsDraft;
  refreshDraft: () => void;
  draftRevision: number;
  onRefresh: () => Promise<string[]>;
  intakeRequest?: {
    orderId: string;
    reason: 'standard' | 'order_edit' | 'other';
    id: number;
  };
  onIntakeRequestHandled?: (id: number) => void;
  requestedCaseId?: string | null;
}) {
  const [draft, setLocalDraft] = useState(initialDraft);
  const mounted = useRef(true);
  const lastRevision = useRef(draftRevision);
  const [selectedCaseId, setSelectedCaseId] = useState<string | null>(
    requestedCaseId ?? null
  );
  const [contactStorageUnavailable, setContactStorageUnavailable] =
    useState(false);
  const [entryMode, setEntryMode] = useState<
    ContactOutcome | 'memo' | 'intake' | null
  >(initialDraft.contact.outcome ?? (initialDraft.memo ? 'memo' : null));

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    setSelectedCaseId(requestedCaseId ?? null);
  }, [order.id, requestedCaseId]);

  useEffect(() => {
    if (lastRevision.current === draftRevision) return;
    lastRevision.current = draftRevision;
    setLocalDraft(initialDraft);
  }, [draftRevision, initialDraft]);
  const updateContact = (
    contact: CsDraft['contact'],
    expectedRequestId?: string,
    expectedAttempt?: string
  ) => {
    if (!canUpdateDraft()) return false;

    let applied = false;

    setDraft(order.id, (current) => {
      const next = withContact(
        current,
        contact,
        expectedRequestId,
        expectedAttempt
      );
      if (next === current) return current;

      applied = true;
      if (mounted.current) setLocalDraft(next);
      return next;
    });

    if (applied && !mounted.current) refreshDraft();

    return applied;
  };

  const updateMemo = (
    memo: CsDraft['memo'],
    expected?: NonNullable<CsDraft['memo']>
  ) => {
    if (!canUpdateDraft()) return false;

    let applied = false;

    setDraft(order.id, (current) => {
      const next = withMemo(current, memo, expected);
      if (next === current) return current;

      applied = true;
      if (mounted.current) setLocalDraft(next);
      return next;
    });

    if (applied && !mounted.current) refreshDraft();

    return applied;
  };

  const savedContact = userId ? loadContactDraft(userId, order.id) : null;
  const savedIntake = userId ? loadCsIntakeDraft(userId, order.id) : null;
  const hasMemoryContact = Boolean(
    draft.contact.outcome ||
    draft.contact.body ||
    draft.contact.followUpOn ||
    draft.contact.outcomeUnknown ||
    draft.contact.keepRequestId
  );
  const activeContact =
    savedContact &&
    (!hasMemoryContact ||
      ((savedContact.outcomeUnknown || savedContact.keepRequestId) &&
        savedContact.requestId !== draft.contact.requestId))
      ? savedContact
      : draft.contact;
  const contactWithDraft = activeContact.outcome;
  const contactNeedsCheck = activeContact.outcomeUnknown;
  const contactHasDraft = Boolean(
    contactNeedsCheck || activeContact.body || activeContact.followUpOn
  );
  const intakeDraftLabel = savedIntake?.outcomeUnknown
    ? '확인 필요'
    : savedIntake && (savedIntake.subject || savedIntake.description)
      ? '적던 글 있음'
      : null;

  useEffect(() => {
    if (intakeRequest?.orderId === order.id) setEntryMode('intake');
  }, [intakeRequest?.id, intakeRequest?.orderId, order.id]);

  useEffect(() => {
    if (entryMode === null && draft.contact.outcome) {
      setEntryMode(draft.contact.outcome);
    }
  }, [draft.contact.outcome, entryMode]);

  const chooseContact = (outcome: ContactOutcome) => {
    if (activeContact.outcomeUnknown) {
      if (activeContact.outcome === outcome) setEntryMode(outcome);
      return;
    }

    setEntryMode(outcome);
    const contact = {
      ...activeContact,
      outcome,
      requestId: activeContact.keepRequestId
        ? activeContact.requestId
        : crypto.randomUUID(),
    };
    if (userId) {
      setContactStorageUnavailable(
        !saveContactDraft(userId, order.id, contact)
      );
    }
    updateContact(contact);
  };

  const chooseMemo = () => {
    setEntryMode('memo');
    if (isMaskedText(order.memo ?? '') || draft.memo) return;
    updateMemo({ text: order.memo ?? '', base: order.memo ?? '' });
  };

  return (
    <section
      id="cs-contact"
      tabIndex={-1}
      className={
        management
          ? 'scroll-mt-20 rounded-md border border-gray-200 bg-white p-4'
          : 'rounded-md border border-gray-200 bg-white p-4'
      }
      aria-label="상담 기록"
    >
      <h2 className="mb-3 text-base font-semibold text-gray-900">상담 기록</h2>
      {management && (
        <div
          role="group"
          aria-label="기록 유형"
          className="mb-3 flex flex-wrap gap-1"
        >
          {(
            [
              ['reached', '통화'],
              ['no_answer', '부재'],
              ['messaged', '문자'],
            ] as const
          ).map(([value, label]) => (
            <button
              key={value}
              type="button"
              className="rounded border px-2 py-1 text-xs aria-pressed:border-primary aria-pressed:font-semibold"
              aria-pressed={
                entryMode === value && activeContact.outcome === value
              }
              disabled={
                !userId ||
                (activeContact.outcomeUnknown &&
                  activeContact.outcome !== value)
              }
              onClick={() => chooseContact(value)}
            >
              {label}
              {contactWithDraft === value && contactHasDraft && (
                <span className="ml-1">
                  {contactNeedsCheck ? '확인 필요' : '적던 글 있음'}
                </span>
              )}
            </button>
          ))}
          <button
            type="button"
            className="rounded border px-2 py-1 text-xs"
            aria-pressed={entryMode === 'memo'}
            disabled={!userId}
            onClick={chooseMemo}
          >
            메모
            {draft.memo && draft.memo.text !== draft.memo.base
              ? ' · 적던 글 있음'
              : ''}
          </button>
          <button
            type="button"
            className="rounded border px-2 py-1 text-xs"
            aria-pressed={entryMode === 'intake'}
            disabled={!userId}
            onClick={() => setEntryMode('intake')}
          >
            상담 접수{intakeDraftLabel ? ` · ${intakeDraftLabel}` : ''}
          </button>
        </div>
      )}
      {management && !userId && userLookupPending && (
        <p role="status" className="mb-2 text-xs text-gray-600">
          담당자를 확인하는 중…
        </p>
      )}
      {management && !userId && userLookupFailed && (
        <div role="alert" className="mb-2 text-xs text-red-600">
          <p>담당자를 확인할 수 없습니다.</p>
          <button
            type="button"
            className="underline"
            onClick={onRetryUserLookup}
          >
            담당자 다시 확인
          </button>
        </div>
      )}
      {contactStorageUnavailable && (
        <p role="alert" className="mb-2 text-xs text-red-600">
          브라우저에 초안을 보관하지 못했습니다. 이 화면을 닫기 전에 저장 결과를
          확인해 주세요.
        </p>
      )}
      <Can
        anyOf={['cs.inquiry.read', 'fulfillment.order.read']}
        fallback={
          management ? (
            <p role="alert" className="text-xs text-red-600">
              연락 기록을 보려면 CS 조회 또는 주문 조회 권한이 필요합니다. 권한
              담당자에게 확인해 주세요.
            </p>
          ) : null
        }
      >
        {management &&
        (entryMode === null ||
          entryMode === 'reached' ||
          entryMode === 'no_answer' ||
          entryMode === 'messaged') ? (
          <ContactLog
            salesOrderId={order.id}
            draft={draft.contact}
            onDraft={updateContact}
            hideOutcomePicker
            canApplyResult={canUpdateDraft}
          />
        ) : !management ? (
          <ReadOnlyContactLog salesOrderId={order.id} />
        ) : null}
      </Can>

      {(!management || entryMode === 'memo') && (
        <div className="mt-4 border-t border-gray-100 pt-4">
          {management && (
            <p className="mb-2 text-xs text-gray-600">
              주문 메모의 현재 값을 고쳐 저장합니다. 이전 값은 이 기록 목록에
              남지 않습니다.
            </p>
          )}
          {management && !isMaskedText(order.memo ?? '') ? (
            <Can
              run={useUpdateSalesOrderMemo}
              fallback={
                <p role="alert" className="text-xs text-red-600">
                  메모를 고치려면 주문 수정과 고객 개인정보 보기 권한이
                  필요합니다. 권한 담당자에게 확인해 주세요.
                </p>
              }
            >
              <MemoEditor
                salesOrderId={order.id}
                memo={order.memo ?? ''}
                draft={draft.memo}
                onDraft={updateMemo}
                canApplyResult={canUpdateDraft}
              />
            </Can>
          ) : management ? (
            <p role="alert" className="text-xs text-red-600">
              가려진 메모는 여기서 고칠 수 없습니다. 메모를 볼 권한을 확인해
              주세요.
            </p>
          ) : (
            <>
              <h3 className="text-sm font-semibold">주문 메모</h3>
              <p className="mt-1 whitespace-pre-wrap break-words text-sm">
                {order.memo || '메모 없음'}
              </p>
            </>
          )}
        </div>
      )}

      {management && entryMode === 'intake' && (
        <CsIntakeForm
          orderId={order.id}
          intakeRequest={intakeRequest}
          onIntakeRequestHandled={onIntakeRequestHandled}
          onSaved={async (result) => {
            setSelectedCaseId(result.caseId);
            await onRefresh();
          }}
          onCheckLinked={async () => {
            const ids = await onRefresh();
            document
              .querySelector('[aria-label="이 주문의 기록"]')
              ?.scrollIntoView();
            return ids;
          }}
          onSelectLinked={setSelectedCaseId}
        />
      )}

      {management ? (
        <CsRecordTimeline
          orderId={order.id}
          memo={order.memo}
          timeline={order.businessTimeline}
          requestedCaseId={selectedCaseId}
          onRefresh={onRefresh}
        />
      ) : (
        <Can anyOf={['cs.inquiry.read']}>
          <LinkedCsCasePanel
            orderId={order.id}
            timeline={order.businessTimeline}
            requestedCaseId={selectedCaseId}
          />
        </Can>
      )}
      {management && (
        <p className="mt-3 text-xs text-gray-500">
          연락 기록과 주문 메모는 CS 사례의 처리 상태와 별개입니다.
        </p>
      )}
    </section>
  );
}

type CsOrderLookupProps = {
  management?: boolean;
  rightRail?: ReactNode;
};

function hasCsDraftContent(drafts: CsDrafts): boolean {
  return Object.values(drafts).some(
    ({ contact, memo }) =>
      Boolean(contact.outcome || contact.body || contact.followUpOn) ||
      (memo !== null && memo.text !== memo.base)
  );
}

export default function CsOrderLookup(props: CsOrderLookupProps) {
  return props.management ? (
    <CsOrderLookupWithUser {...props} />
  ) : (
    <CsOrderLookupInner {...props} />
  );
}

function CsOrderLookupWithUser(props: CsOrderLookupProps) {
  const me = useMe();
  const userId = me.data?.id;

  return (
    <CsOrderLookupInner
      {...props}
      userId={userId}
      userLookupPending={!userId && me.isPending === true}
      userLookupFailed={!userId && me.isError === true}
      onRetryUserLookup={() => void me.refetch()}
    />
  );
}

type TraverseEvent = Event & {
  navigationType: string;
  destination: { url: string };
};

function CsOrderLookupInner({
  management = false,
  rightRail,
  userId,
  userLookupPending,
  userLookupFailed,
  onRetryUserLookup,
}: {
  management?: boolean;
  rightRail?: ReactNode;
  userId?: string;
  userLookupPending?: boolean;
  userLookupFailed?: boolean;
  onRetryUserLookup?: () => void;
}) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const orderId = searchParams.get('orderId') ?? '';
  const requestedCaseId = searchParams.get('csCaseId');
  const latestUserId = useRef(userId);
  latestUserId.current = userId;
  const requestedLineId = searchParams.get('lineId');
  const requestedAction = searchParams.get('action');
  const intakeRequestId = useRef(0);
  const [intakeRequest, setIntakeRequest] = useState<{
    orderId: string;
    reason: 'standard' | 'order_edit' | 'other';
    id: number;
  }>();
  const targetLineRow = useRef<HTMLTableRowElement | null>(null);
  const drafts = useRef<CsDrafts>({});
  const draftOwner = useRef<string | undefined>(undefined);
  if (draftOwner.current !== userId) {
    drafts.current = {};
  }
  draftOwner.current = userId;
  const [contactDirty, setContactDirty] = useState(false);
  const [draftRevision, setDraftRevision] = useState(0);
  const [activeWork, setActiveWork] = useState<{
    orderId: string;
    action: OrderWorkAction;
  } | null>(null);
  const [activeFulfillmentWork, setActiveFulfillmentWork] = useState<{
    orderId: string;
    request: FulfillmentWorkRequest;
  } | null>(null);
  const [activeFulfillmentPendingKey, setActiveFulfillmentPendingKey] =
    useState<string | null>(null);
  const onFulfillmentPendingKeyChange = useCallback(
    (key: string | null) => setActiveFulfillmentPendingKey(key),
    []
  );
  const fulfillmentRequestId = useRef(0);

  useEffect(() => {
    setActiveFulfillmentWork(null);
    setActiveFulfillmentPendingKey(null);
  }, [orderId]);
  const [lineSelection, setLineSelection] = useState<{
    orderId: string;
    lineId: string | null;
    unmatched?: boolean;
  } | null>(null);
  const initializedLineOrder = useRef<string | null>(null);
  const [lineSwitch, setLineSwitch] = useState<{
    lineId: string;
    action?: 'cancel' | 'line_composition';
    opener?: HTMLButtonElement;
  } | null>(null);
  const lineSwitchReturnFocus = useRef<HTMLElement | null>(null);
  const [lineMessage, setLineMessage] = useState<{
    lineId: string;
    text: string;
  } | null>(null);
  const lineMenuButtons = useRef(new Map<string, HTMLButtonElement>());
  const [recordsLine, setRecordsLine] = useState<string | null>(null);
  const workOpener = useRef<{
    orderId: string;
    button: HTMLButtonElement;
    fromLine?: boolean;
  } | null>(null);
  const [workStatus, setWorkStatus] = useState<
    Record<string, Partial<Record<OrderWorkAction, OrderWorkStatus>>>
  >({});
  const [fulfillmentDialog, setFulfillmentDialog] =
    useState<FulfillmentDialogState>({
      labels: [],
      unsettled: false,
    });
  const dialogRef = useRef(fulfillmentDialog);
  dialogRef.current = fulfillmentDialog;
  const workStatusRef = useRef(workStatus);
  workStatusRef.current = workStatus;
  const orderIdRef = useRef(orderId);
  orderIdRef.current = orderId;
  const currentWorkStatus = workStatus[orderId] ?? {};
  const workDirty = Object.values(currentWorkStatus).some(
    (status) => status?.dirty
  );
  const dirty = contactDirty || workDirty;
  const contactDirtyRef = useRef(contactDirty);
  contactDirtyRef.current = contactDirty;
  const dirtyRef = useRef(dirty);
  dirtyRef.current = dirty;
  const firstDirtyHref = useRef<string | null>(null);
  const backGuard = useRef<ReturnType<typeof createBackGuard> | null>(null);
  const routerRef = useRef(router);
  routerRef.current = router;

  const setDraft = useCallback<SetCsDraft>((id, change) => {
    const current = drafts.current[id] ?? emptyCsDraft();
    const next = change(current);
    if (next === current) return;

    drafts.current[id] = next;
    setContactDirty(hasCsDraftContent(drafts.current));
  }, []);

  const discardDrafts = useCallback(() => {
    if (userId) clearSafeContactDrafts(userId);
    drafts.current = {};
    setContactDirty(false);
    setWorkStatus({});
  }, [userId]);

  const lastDraftUser = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (lastDraftUser.current && lastDraftUser.current !== userId) {
      if (lastDraftUser.current && !userId) {
        markCsDraftSignedOut(lastDraftUser.current);
      }
      setContactDirty(hasCsDraftContent(drafts.current));
      setWorkStatus({});
    }
    lastDraftUser.current = userId;
  }, [userId]);

  const reportWorkStatus = useCallback(
    (id: string, action: OrderWorkAction, status: OrderWorkStatus) => {
      setWorkStatus((current) => {
        const previous = current[id]?.[action];
        if (
          previous?.dirty === status.dirty &&
          previous.pending === status.pending &&
          previous.busy === status.busy
        )
          return current;

        return {
          ...current,
          [id]: { ...current[id], [action]: status },
        };
      });
    },
    []
  );

  useEffect(() => {
    if (!orderId || !management) return;

    const keys: Record<OrderWorkAction, string> = {
      cancel: pendingCancelStorageKey(orderId),
      recipient: pendingRecipientStorageKey(orderId),
      line_composition: lineCompositionStorageKey(orderId),
      send_extra: sendExtraStorageKey(orderId),
    };

    for (const action of Object.keys(keys) as OrderWorkAction[]) {
      try {
        if (window.sessionStorage.getItem(keys[action])) {
          reportWorkStatus(orderId, action, { dirty: false, pending: true });
        }
      } catch {
        // 작업 패널이 열리면 기존 복구 안내가 저장소 오류를 설명한다.
      }
    }
  }, [management, orderId, reportWorkStatus]);
  const reportFulfillmentDialog = useCallback(
    (state: FulfillmentDialogState) => {
      setFulfillmentDialog((current) =>
        current.unsettled === state.unsettled &&
        current.labels.join('|') === state.labels.join('|')
          ? current
          : state
      );
    },
    []
  );

  const confirmOrderSwitch = useCallback(() => {
    const decision = orderSwitchDecision(
      workStatusRef.current[orderIdRef.current] ?? {},
      dialogRef.current
    );

    if (decision.kind === 'block') {
      window.alert(
        '보류·순위 변경을 전송 중이거나 결과를 확인해야 합니다. 원래 주문에서 결과를 확인한 뒤 이동해 주세요.'
      );
      return false;
    }

    if (
      decision.kind === 'confirm' &&
      !window.confirm(
        `저장하지 않은 내용(${decision.labels.join('·')})이 버려집니다. 다른 주문을 여시겠습니까?`
      )
    ) {
      return false;
    }

    if (decision.kind === 'confirm') {
      if (!contactDirtyRef.current) backGuard.current?.release();
      setWorkStatus((current) => {
        const id = orderIdRef.current;
        const next = { ...current[id] };
        const actions: OrderWorkAction[] = [
          'cancel',
          'recipient',
          'line_composition',
          'send_extra',
        ];
        for (const action of actions) {
          if (next[action]?.dirty)
            next[action] = { ...next[action], dirty: false };
        }
        return { ...current, [id]: next };
      });
      setActiveWork(null);
      setActiveFulfillmentWork(null);
      setFulfillmentDialog({ labels: [], unsettled: false });
    }

    return true;
  }, []);
  const leave = useCallback(
    (go: () => void) => {
      if (!window.confirm(LEAVE_MESSAGE)) return;
      backGuard.current?.release();
      discardDrafts();
      go();
    },
    [discardDrafts]
  );

  // 주문별 접수·연락 초안은 남기고, 저장 전 작업 입력은 주문 전환에서만 따로 묻는다.
  const staysOnPage = useCallback(
    (url: URL) => url.pathname === window.location.pathname,
    []
  );

  useEffect(() => {
    if (!dirty && fulfillmentDialog.labels.length === 0) return;

    const onClick = (event: MouseEvent) => {
      const anchor = (event.target as Element | null)?.closest?.('a[href]');
      if (!(anchor instanceof HTMLAnchorElement)) return;
      if (event.defaultPrevented || event.button !== 0) return;

      const url = new URL(anchor.href, window.location.href);
      const modified =
        event.metaKey || event.ctrlKey || event.shiftKey || event.altKey;
      const newTab = !!anchor.target && anchor.target !== '_self';
      const targetOrderId = url.searchParams.get('orderId') ?? '';
      const orderSwitch =
        management &&
        url.origin === window.location.origin &&
        staysOnPage(url) &&
        (workDirty || fulfillmentDialog.labels.length > 0) &&
        targetOrderId !== orderId;

      if (orderSwitch && !modified && !newTab) {
        event.preventDefault();
        event.stopPropagation();
        if (confirmOrderSwitch())
          router.push(url.pathname + url.search + url.hash);
        return;
      }

      const action = routeLinkClick({
        insidePreview: false,
        dirty,
        sameOrigin: url.origin === window.location.origin,
        samePage: staysOnPage(url),
        modified,
        newTab,
      });
      if (action !== 'confirm') return;

      event.preventDefault();
      event.stopPropagation();
      leave(() => navigateTo(router, url.pathname + url.search + url.hash));
    };

    document.addEventListener('click', onClick, true);
    return () => document.removeEventListener('click', onClick, true);
  }, [
    confirmOrderSwitch,
    dirty,
    fulfillmentDialog.labels.length,
    leave,
    management,
    orderId,
    router,
    staysOnPage,
    workDirty,
  ]);

  useEffect(() => {
    if (!dirty) return;
    return registerNavigationGuard((go) => leave(go), staysOnPage);
  }, [dirty, leave, staysOnPage]);

  useEffect(() => {
    const guard = createBackGuard({
      history: window.history,
      href: () => window.location.href,
      confirm: (message) => window.confirm(message),
      discard: discardDrafts,
      fallback: () => routerRef.current.replace('/cs/management'),
      setTimer: (run, ms) => {
        const id = window.setTimeout(run, ms);
        return () => window.clearTimeout(id);
      },
    });
    backGuard.current = guard;
    const navigation = (window as { navigation?: EventTarget }).navigation;

    const onPopState = () => {
      const nextOrderId =
        new URL(window.location.href).searchParams.get('orderId') ?? '';
      if (
        management &&
        (window.location.pathname === '/cs/management' ||
          window.location.pathname === '/cs') &&
        nextOrderId !== orderIdRef.current
      )
        return; // 주문 전환은 아래 onTraverse 가 먼저 물었다

      const baseline = firstDirtyHref.current;
      const sameCsPage =
        baseline !== null &&
        window.location.pathname === new URL(baseline).pathname;
      const state: unknown = window.history.state;
      const atSentinel =
        !!state && typeof state === 'object' && SENTINEL_KEY in state;

      // 같은 작업대의 주문·상품 이력은 초안이 메모리에 남는다. 최초 진입 항목으로
      // 돌아왔을 때만 범용 back guard가 다음 화면 이탈을 확인한다.
      if (
        dirtyRef.current &&
        sameCsPage &&
        (window.location.href !== baseline || atSentinel)
      ) {
        return;
      }
      guard.onPopState();
    };
    // popstate 때는 라우터가 이미 새 주문을 그렸다. 이동하기 전에 묻고, 취소하면 이력도 그대로 둔다.
    const onTraverse = (event: Event) => {
      const move = event as TraverseEvent;
      if (!management || move.navigationType !== 'traverse' || !move.cancelable)
        return;

      const next = new URL(move.destination.url);
      if (
        next.origin !== window.location.origin ||
        (next.pathname !== '/cs/management' && next.pathname !== '/cs') ||
        (next.searchParams.get('orderId') ?? '') === orderIdRef.current
      )
        return;

      if (!confirmOrderSwitch()) move.preventDefault();
    };
    const onLeave = () => guard.left();
    navigation?.addEventListener('navigate', onTraverse);
    window.addEventListener('popstate', onPopState);
    window.addEventListener('pagehide', onLeave);
    window.addEventListener('beforeunload', onLeave);

    return () => {
      navigation?.removeEventListener('navigate', onTraverse);
      window.removeEventListener('popstate', onPopState);
      window.removeEventListener('pagehide', onLeave);
      window.removeEventListener('beforeunload', onLeave);
      guard.dispose();
      backGuard.current = null;
    };
  }, [confirmOrderSwitch, discardDrafts, management]);

  useEffect(() => {
    if (dirty && !firstDirtyHref.current)
      firstDirtyHref.current = window.location.href;
    if (!dirty) firstDirtyHref.current = null;
    backGuard.current?.sync(dirty);
  }, [dirty]);

  useEffect(() => {
    if (!dirty) return;
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      if (!isLeavingAfterSignout()) event.preventDefault();
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [dirty]);

  const {
    data: order,
    isLoading,
    error,
    dataUpdatedAt,
    isFetching,
    refetch,
  } = useQuery({
    queryKey: ['cs', 'sales-order', orderId],
    queryFn: () => orders.salesOrders.getSalesOrder(orderId),
    enabled: !!orderId,
  });

  const readinessQuery = useQuery({
    queryKey: orderActionReadinessKey(orderId),
    queryFn: () => readOrderActionReadiness(orderId),
    enabled: management && !!orderId,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    refetchInterval: false,
  });
  const readiness: OrderActionReadinessView =
    readinessQuery.isPending || readinessQuery.isFetching
      ? { state: 'loading' }
      : readinessQuery.isError || !readinessQuery.data
        ? { state: 'error', retry: () => void readinessQuery.refetch() }
        : { state: 'ready', data: readinessQuery.data };

  const lines = useMemo(() => order?.lines ?? [], [order]);
  const urlTarget = csLineTarget(lines, requestedLineId);
  const target =
    lineSelection?.orderId === orderId
      ? lineSelection.unmatched
        ? { kind: 'unmatched' as const }
        : csLineTarget(lines, lineSelection.lineId)
      : urlTarget;

  useEffect(() => {
    if (
      !management ||
      !order ||
      order.id !== orderId ||
      initializedLineOrder.current === orderId
    )
      return;

    initializedLineOrder.current = orderId;
    setLineSelection({
      orderId,
      lineId: urlTarget.kind === 'line' ? urlTarget.lineId : null,
      unmatched: urlTarget.kind === 'unmatched',
    });
    setLineMessage(null);
    setLineSwitch(null);
    setRecordsLine(null);
  }, [management, order, orderId, urlTarget.kind]);

  useEffect(() => {
    if (
      !management ||
      requestedAction !== 'cancel_line' ||
      urlTarget.kind !== 'line' ||
      target.kind !== 'line' ||
      target.lineId !== requestedLineId ||
      order?.id !== orderId
    ) {
      return;
    }

    setActiveFulfillmentWork(null);
    setActiveWork({ orderId, action: 'cancel' });
  }, [
    management,
    order?.id,
    orderId,
    requestedAction,
    requestedLineId,
    target.kind,
    urlTarget.kind,
  ]);

  useEffect(() => {
    if (
      !management ||
      (activeWork?.orderId !== orderId &&
        activeFulfillmentWork?.orderId !== orderId)
    )
      return;

    const frame = window.requestAnimationFrame(() => {
      focusAndScrollTo(document.getElementById('cs-open-work-panel'));
    });

    return () => window.cancelAnimationFrame(frame);
  }, [activeWork, activeFulfillmentWork, management, orderId]);

  const variantIds = useMemo(
    () =>
      Array.from(
        new Set(lines.map((l) => l.variantId).filter((v): v is string => !!v))
      ),
    [lines]
  );
  const variantQuery = useVariantsBatch(variantIds, true);
  const variantMap = variantQuery.data;
  const linesWithOption = lines.map((line) => {
    const variant = line.variantId
      ? variantMap?.get(line.variantId)
      : undefined;
    const optionState = variant
      ? ('known' as const)
      : variantQuery.isLoading
        ? ('loading' as const)
        : ('unknown' as const);

    return {
      ...line,
      optionState,
      optionText: optionTextOf({
        optionName: variant?.optionLabel ?? undefined,
        optionState,
      }),
    };
  });
  const medusaOrderId = order?.channelOrderId?.startsWith('order_')
    ? order.channelOrderId
    : undefined;
  const {
    data: medusaOrder,
    isPending: medusaPending,
    isError: medusaError,
  } = useMedusaOrderById(medusaOrderId);
  const almondDesignByItem = useMemo(
    () =>
      new Map(
        (medusaOrder?.order?.items ?? []).flatMap((item) =>
          typeof item.metadata?.almond_design_id === 'string'
            ? [[item.id, item.metadata.almond_design_id] as const]
            : []
        )
      ),
    [medusaOrder]
  );

  const displayLineName = (index: number) => {
    const line = lines[index];
    const name = line?.productName ?? '상품';
    const duplicate =
      lines.filter((item) => (item.productName ?? '상품') === name).length > 1;

    return duplicate ? `${name} (${index + 1}번째 줄)` : name;
  };
  const selectedLineIndex =
    target.kind === 'line'
      ? lines.findIndex((line) => line.id === target.lineId)
      : -1;
  const selectedLineName =
    selectedLineIndex >= 0 ? displayLineName(selectedLineIndex) : null;

  const commitLine = (
    lineId: string,
    action?: 'cancel' | 'line_composition',
    opener?: HTMLButtonElement
  ) => {
    setLineSelection({ orderId, lineId });
    setLineMessage(null);
    setRecordsLine(null);
    setWorkStatus((previous) => ({
      ...previous,
      [orderId]: {
        ...previous[orderId],
        cancel: { dirty: false, pending: false },
        line_composition: { dirty: false, pending: false },
      },
    }));

    if (action) {
      setActiveFulfillmentWork(null);
      setActiveWork({ orderId, action });
      if (opener)
        workOpener.current = { orderId, button: opener, fromLine: true };
    }
  };

  const chooseLine = (
    lineId: string,
    action?: 'cancel' | 'line_composition',
    opener?: HTMLButtonElement,
    returnFocus?: HTMLElement
  ) => {
    if (target.kind === 'line' && target.lineId === lineId) {
      if (action) {
        setActiveFulfillmentWork(null);
        setActiveWork({ orderId, action });
        if (opener)
          workOpener.current = { orderId, button: opener, fromLine: true };
      }
      return;
    }

    const lineWork = [
      currentWorkStatus.cancel,
      currentWorkStatus.line_composition,
    ];
    if (lineWork.some((status) => status?.pending || status?.busy)) {
      setLineMessage({
        lineId,
        text: '같은 작업 결과를 확인한 뒤 다른 상품 줄을 고르세요.',
      });
      return;
    }

    if (lineWork.some((status) => status?.dirty)) {
      lineSwitchReturnFocus.current = returnFocus ?? opener ?? null;
      setLineSwitch({ lineId, action, opener });
      return;
    }

    commitLine(lineId, action, opener);
  };

  if (!orderId) {
    return management ? (
      <div className="grid min-w-0 items-start gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(17rem,18rem)]">
        <div className="rounded-md border border-gray-200 bg-white p-6 text-sm text-gray-600">
          왼쪽에서 주문을 찾아 선택하면 상품, 출고, 상담 기록을 함께 볼 수
          있습니다.
        </div>
        {rightRail && <div className="min-w-0">{rightRail}</div>}
      </div>
    ) : (
      <CsOrderSearch />
    );
  }

  if (isLoading) {
    return management ? (
      <div className="grid min-w-0 items-start gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(17rem,18rem)]">
        <div className="p-4 text-sm text-gray-500">
          주문 정보를 불러오는 중…
        </div>
        {rightRail && <div className="min-w-0">{rightRail}</div>}
      </div>
    ) : (
      <div className="p-4 text-sm text-gray-500">주문 정보를 불러오는 중…</div>
    );
  }

  if (!order || order.id !== orderId) {
    const status = error ? parseServerError(error).status : null;
    const message =
      status === 403
        ? '주문을 읽으려면 주문 조회 권한이 필요합니다.'
        : status === 404
          ? '주문을 찾을 수 없습니다. 주문번호를 다시 확인해 주세요.'
          : '주문 정보를 읽지 못했습니다. 다시 불러와 주세요.';

    return (
      <div className="grid min-w-0 items-start gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(17rem,18rem)]">
        <div className="rounded-md border border-red-200 bg-red-50 p-6 text-sm text-red-700">
          {message}
          <button
            type="button"
            className="ml-2 underline"
            onClick={() => void refetch()}
          >
            다시 불러오기
          </button>
        </div>
        {management && rightRail && <div className="min-w-0">{rightRail}</div>}
      </div>
    );
  }

  const addr = parseAddress(order.shippingAddress);
  const customerOrderNo =
    formatCustomerOrderNo(
      order.displayOrderNo,
      order.orderDate ? String(order.orderDate) : undefined,
      order.channelOrderId
    ) || '번호 확인 필요';
  const linkedOrderNo = order.channelOrderId || order.displayOrderNo;
  const openWork = activeWork?.orderId === order.id ? activeWork.action : null;
  const openFulfillmentWork =
    activeFulfillmentWork?.orderId === order.id
      ? activeFulfillmentWork.request
      : null;
  const pendingActions = (
    Object.keys(currentWorkStatus) as OrderWorkAction[]
  ).filter((action) => currentWorkStatus[action]?.pending);

  return (
    <div
      className={
        management
          ? 'min-w-0'
          : 'grid items-start gap-4 xl:grid-cols-[18rem_minmax(0,1fr)]'
      }
    >
      {!management && (
        <aside className="xl:sticky xl:top-4" aria-label="다른 주문 찾기">
          <CsOrderSearch />
        </aside>
      )}

      <div
        className={
          management
            ? 'grid min-w-0 items-start gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(17rem,18rem)]'
            : 'flex min-w-0 flex-col gap-4'
        }
      >
        <div
          className={
            management
              ? 'flex items-center gap-2 xl:col-span-2'
              : 'flex items-center gap-2'
          }
        >
          <h2 className="shrink-0 text-lg font-semibold text-gray-900">
            {management ? '선택 주문' : 'CS 주문조회'}
          </h2>
          <span className="min-w-0 flex-1 break-all text-sm text-gray-500">
            {customerOrderNo}
          </span>
          {management && (
            <div className="flex shrink-0 flex-wrap gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => {
                  const results = document.getElementById(
                    'cs-order-search-results'
                  );
                  const selectedResult = results?.querySelector<HTMLElement>(
                    'a[aria-current="true"]'
                  );
                  const target =
                    selectedResult ??
                    results ??
                    document.getElementById('cs-order-search');

                  focusAndScrollTo(target);
                }}
              >
                검색 결과로 이동
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="xl:hidden"
                onClick={() => {
                  const contact = document.getElementById('cs-contact');

                  focusAndScrollTo(contact);
                }}
              >
                상담 기록으로 이동
              </Button>
            </div>
          )}
        </div>

        <div className="flex min-w-0 flex-col gap-4">
          {management && (
            <div className="min-w-0">
              <OrderStatusStrip
                order={order}
                paymentStatus={medusaOrder?.order?.payment_status}
                paymentPending={!!medusaOrderId && medusaPending}
                paymentFailed={!!medusaOrderId && medusaError}
                confirmedAt={dataUpdatedAt}
                stale={!!error}
                refreshing={isFetching}
                onRefresh={() => void refetch()}
              />
            </div>
          )}

          {/* 주문 헤더 */}
          <section className="rounded-md border border-gray-200 bg-white p-4">
            <h3 className="mb-3 text-sm font-semibold text-gray-700">
              주문 정보
            </h3>
            <div className="grid grid-cols-2 gap-4 md:grid-cols-4">
              {/* CS 는 고객이 불러주는 번호로 대조하는 화면이라 내부 ID 가 아니라 고객 주문번호를 앞에 둔다. */}
              <Field label="주문번호" value={customerOrderNo} />
              <Field
                label="판매처 주문번호"
                value={shownChannelOrderNo(order.channelOrderId ?? '-')}
              />
              <Field
                label="판매채널"
                value={formatChannel(order.salesChannel)}
              />
              <Field
                label="주문상태"
                value={salesOrderStatusLabel(order.status)}
              />
              {medusaOrder?.order?.payment_status && (
                <Field
                  label="결제"
                  value={paymentStatusLabel(medusaOrder.order.payment_status)}
                />
              )}
              {/* 관리 화면은 위 상태 띠가 셀메이트 송장까지 보고 단계를 적는다 */}
              {!management &&
                shipmentPhaseLabel(toShipmentPhase(order.shipmentPhase)) && (
                  <Field
                    label="출고 단계"
                    value={shipmentPhaseLabel(
                      toShipmentPhase(order.shipmentPhase)
                    )}
                  />
                )}
              <Field
                label="주문일시"
                value={formatOrderDateTime(order.orderDate)}
              />
              <Field label="주문금액" value={formatWon(order.totalAmount)} />
              <Field label="배송비" value={formatWon(order.shippingFee)} />
            </div>
          </section>

          <div className="min-w-0">
            <OrderFulfillmentSection
              orderId={order.id}
              orderNo={customerOrderNo}
              fulfillmentOrder={order.fulfillmentOrder}
              lineRouteCounts={order.lineRouteCounts}
              readiness={management ? readiness : undefined}
              onReadinessChanged={() => void readinessQuery.refetch()}
              onDialogStateChange={reportFulfillmentDialog}
              onSelectFulfillment={
                management
                  ? (action, shipmentId, opener, replacingPendingKey) => {
                      fulfillmentRequestId.current += 1;
                      workOpener.current = {
                        orderId: order.id,
                        button: opener,
                      };
                      setActiveWork(null);
                      setActiveFulfillmentPendingKey(null);
                      setActiveFulfillmentWork({
                        orderId: order.id,
                        request: {
                          action,
                          shipmentId,
                          requestId: fulfillmentRequestId.current,
                          replacingPendingKey,
                        },
                      });
                    }
                  : undefined
              }
              activeFulfillmentPendingKey={
                management ? activeFulfillmentPendingKey : undefined
              }
              onStartIntake={
                management
                  ? (reason) => {
                      intakeRequestId.current += 1;
                      setIntakeRequest({
                        orderId: order.id,
                        reason,
                        id: intakeRequestId.current,
                      });
                    }
                  : undefined
              }
            />
          </div>

          {management && (
            <Can anyOf={['order.order.read']}>
              <div className="min-w-0">
                <OrderBoxWaybills orderId={order.id} />
              </div>
            </Can>
          )}

          {target.kind === 'unmatched' && (
            <div
              role="alert"
              className="rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900"
            >
              연결된 상품 줄을 이 주문에서 확인하지 못했습니다. 아래 주문
              상품에서 다시 확인해 주세요.
            </div>
          )}

          {target.kind === 'line' && (
            <div
              role="status"
              className="rounded-md border border-primary p-3 text-sm text-gray-900"
            >
              연결된 상품 줄을 아래 목록에서 강조했습니다. 편집하기 전에 상품과
              옵션을 다시 확인해 주세요.
              <button
                type="button"
                aria-controls="cs-selected-order-line"
                className="ml-2 rounded text-primary underline focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2"
                onClick={() => {
                  targetLineRow.current?.scrollIntoView({ block: 'center' });
                  targetLineRow.current?.focus({ preventScroll: true });
                }}
              >
                선택 상품으로 이동
              </button>
            </div>
          )}

          {management &&
            requestedAction === 'cancel_line' &&
            target.kind === 'line' && (
              <p className="rounded-md border border-blue-200 bg-blue-50 p-3 text-sm text-blue-900">
                주문내역에서 선택한 상품의 취소 작업을 아래에서 확인하세요. 적용
                전 현재 상태와 영향을 다시 확인합니다.
              </p>
            )}

          {management &&
            requestedAction === 'cancel_line' &&
            !requestedLineId && (
              <p
                role="status"
                className="rounded-md border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900"
              >
                취소할 상품 줄을 고르세요
              </p>
            )}

          {management && target.kind === 'order' && lines.length > 0 && (
            <p className="rounded-md border border-gray-200 bg-white p-3 text-sm text-gray-700">
              아래 주문 상품에서 작업할 상품을 선택하세요.
            </p>
          )}

          <section className="rounded-md border border-gray-200 bg-white p-4">
            <h3 className="mb-2 text-sm font-semibold text-gray-700">
              주문 처리
            </h3>
            <div className="flex flex-wrap gap-3 text-sm">
              {linkedOrderNo && (
                <CanOpen screen="/cs/return-exchange">
                  <Link
                    className="text-primary underline"
                    href={`/cs/return-exchange?bucket=all&period=all&q=${encodeURIComponent(linkedOrderNo)}`}
                  >
                    반품·교환 진행 내역
                  </Link>
                </CanOpen>
              )}
            </div>
            <p className="mt-2 text-xs text-gray-500">
              상품 취소는 아래에서 영향 확인 후 진행합니다. 환불·반품·출고
              작업은 각각의 결과와 권한을 확인해야 합니다.
            </p>
          </section>

          {management && (
            <div className="min-w-0">
              <OrderActionChoices
                key={order.id}
                status={order.status}
                returnTarget={{
                  medusaOrderId,
                  status: order.status,
                  phase: toShipmentPhase(order.shipmentPhase),
                }}
                hasLines={lines.length > 0}
                readiness={readiness}
                onSelect={(action, opener) => {
                  workOpener.current = { orderId: order.id, button: opener };
                  setActiveFulfillmentWork(null);
                  setActiveWork({ orderId: order.id, action });
                }}
                pendingActions={pendingActions}
                returnHref={
                  linkedOrderNo
                    ? `/cs/return-exchange?bucket=all&period=all&q=${encodeURIComponent(linkedOrderNo)}`
                    : undefined
                }
              />
            </div>
          )}

          {management && (
            <div
              id="cs-open-work-panel"
              tabIndex={-1}
              hidden={!openWork && !openFulfillmentWork}
              className="min-w-0 scroll-mt-[4.5rem]"
            >
              <div className="mb-2 flex items-center justify-between gap-3">
                {selectedLineName &&
                  (openWork === 'cancel' ||
                    openWork === 'line_composition') && (
                    <h3 className="font-semibold text-gray-900">
                      작업 대상: {selectedLineName}
                    </h3>
                  )}
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => {
                    setActiveWork(null);
                    setActiveFulfillmentWork(null);
                    if (workOpener.current?.orderId === order.id) {
                      if (workOpener.current.fromLine) {
                        workOpener.current.button.scrollIntoView?.({
                          block: 'nearest',
                        });
                        workOpener.current.button.focus();
                      } else {
                        workOpener.current.button.focus({
                          preventScroll: true,
                        });
                      }
                    }
                  }}
                >
                  작업 패널 닫기
                </Button>
              </div>
              <OrderWorkStatusContext.Provider
                key={order.id}
                value={reportWorkStatus}
              >
                <div hidden={openWork !== 'cancel'}>
                  <CancelActionGate
                    key={`${order.id}:${target.kind === 'line' ? target.lineId : ''}`}
                    orderId={order.id}
                    lines={linesWithOption}
                    targetLineId={
                      target.kind === 'line' ? target.lineId : undefined
                    }
                    closed={
                      order.status === 'cancelled' || order.status === 'timeout'
                    }
                    walletIntentId={order.walletIntentId}
                  />
                </div>
                <div hidden={openWork !== 'recipient'}>
                  <RecipientActionGate
                    orderId={order.id}
                    closed={
                      order.status === 'cancelled' || order.status === 'timeout'
                    }
                  />
                </div>
                <div hidden={openWork !== 'line_composition'}>
                  <LineCompositionActionGate
                    key={`${order.id}:${target.kind === 'line' ? target.lineId : ''}`}
                    orderId={order.id}
                    lines={linesWithOption}
                    targetLineId={
                      target.kind === 'line' ? target.lineId : undefined
                    }
                    closed={
                      order.status === 'cancelled' || order.status === 'timeout'
                    }
                  />
                </div>
                <div hidden={openWork !== 'send_extra'}>
                  <SendExtraActionGate
                    orderId={order.id}
                    lines={linesWithOption}
                    originalTotalAmount={order.totalAmount}
                    closed={
                      order.status === 'cancelled' || order.status === 'timeout'
                    }
                  />
                </div>
              </OrderWorkStatusContext.Provider>
              {openFulfillmentWork && order.fulfillmentOrder && (
                <CsFulfillmentWorkPanel
                  key={`${order.id}:${openFulfillmentWork.shipmentId}`}
                  foId={order.fulfillmentOrder.id}
                  orderNo={customerOrderNo}
                  request={openFulfillmentWork}
                  onReadinessChanged={() => void readinessQuery.refetch()}
                  onPendingKeyChange={onFulfillmentPendingKeyChange}
                />
              )}
            </div>
          )}

          {/* 고객/배송 정보 */}
          <section className="rounded-md border border-gray-200 bg-white p-4">
            <h3 className="mb-3 text-sm font-semibold text-gray-700">
              고객 / 배송
            </h3>
            <div className="grid grid-cols-2 gap-4 md:grid-cols-4">
              <Field label="주문자" value={order.customerName} />
              <Field label="이메일" value={order.customerEmail} />
              <Field label="연락처" value={addr.phone ?? order.customerPhone} />
              <Field
                label="수령인"
                value={addr.recipient ?? order.customerName}
              />
              <Field
                label="배송지"
                value={
                  typeof order.shippingAddress === 'string'
                    ? '배송지 형식 확인 필요'
                    : addr.address
                }
              />
              {addr.personalCustomsCode && (
                <Field label="통관부호" value={addr.personalCustomsCode} />
              )}
            </div>
          </section>

          {/* 주문 상품 + 옵션 */}
          <section
            className={
              management
                ? 'min-w-0 overflow-x-auto rounded-md border border-gray-200 bg-white p-4'
                : 'rounded-md border border-gray-200 bg-white p-4'
            }
          >
            <h3 className="mb-3 text-sm font-semibold text-gray-700">
              주문 상품 ({lines.length})
            </h3>
            {linesWithOption.some((line) => line.optionState === 'unknown') && (
              <UnknownOptionNotice
                failed={variantQuery.isError}
                retrying={variantQuery.isFetching}
                onRetry={() => void variantQuery.refetch()}
              />
            )}
            <table className="w-full min-w-[560px] border-collapse text-sm">
              <thead>
                <tr className="border-b border-gray-200 text-left text-xs text-gray-500">
                  {management && <th className="p-2">줄 선택·작업</th>}
                  <th className="p-2">상품명</th>
                  <th className="p-2">옵션</th>
                  <th className="p-2 text-right">수량</th>
                  <th className="p-2 text-right">단가</th>
                  <th className="p-2 text-right">금액</th>
                </tr>
              </thead>
              <tbody>
                {lines.length === 0 && (
                  <tr>
                    <td
                      colSpan={management ? 6 : 5}
                      className="p-4 text-center text-gray-400"
                    >
                      상품 정보가 없습니다.
                    </td>
                  </tr>
                )}
                {linesWithOption.map((line, idx) => {
                  const lineId =
                    'id' in line && typeof line.id === 'string'
                      ? line.id
                      : undefined;
                  const lineName = displayLineName(idx);
                  const channelItemId =
                    'channelOrderItemId' in line &&
                    typeof line.channelOrderItemId === 'string'
                      ? line.channelOrderItemId
                      : undefined;
                  const variant = line.variantId
                    ? variantMap?.get(line.variantId)
                    : undefined;
                  // core 라인 값이 출고 안내와 같은 근거다. 옛 응답이면 Medusa 주문에서 찾는다
                  const almondDesignId =
                    line.almondDesignId ??
                    almondDesignByItem.get(channelItemId ?? '');
                  return (
                    <Fragment key={lineId ?? idx}>
                      <tr
                        ref={
                          target.kind === 'line' && lineId === target.lineId
                            ? targetLineRow
                            : undefined
                        }
                        id={
                          target.kind === 'line' && lineId === target.lineId
                            ? 'cs-selected-order-line'
                            : undefined
                        }
                        tabIndex={
                          target.kind === 'line' && lineId === target.lineId
                            ? -1
                            : undefined
                        }
                        className={
                          target.kind === 'line' && lineId === target.lineId
                            ? 'scroll-mt-[4.5rem] border-b border-primary bg-amber-50 last:border-0'
                            : 'border-b border-gray-100 last:border-0'
                        }
                        data-cs-target-line={
                          target.kind === 'line' && lineId === target.lineId
                            ? 'true'
                            : undefined
                        }
                      >
                        {management && (
                          <td className="whitespace-nowrap p-2">
                            {lineId && (
                              <div className="flex items-center gap-2">
                                <input
                                  type="radio"
                                  name={`cs-order-line-${order.id}`}
                                  aria-label={lineName}
                                  aria-checked={
                                    target.kind === 'line' &&
                                    target.lineId === lineId
                                  }
                                  checked={
                                    target.kind === 'line' &&
                                    target.lineId === lineId
                                  }
                                  className="accent-primary focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2"
                                  onChange={(event) =>
                                    chooseLine(
                                      lineId,
                                      undefined,
                                      undefined,
                                      event.currentTarget
                                    )
                                  }
                                />
                                <DropdownMenu>
                                  <DropdownMenuTrigger asChild>
                                    <button
                                      type="button"
                                      ref={(node) => {
                                        if (node)
                                          lineMenuButtons.current.set(
                                            lineId,
                                            node
                                          );
                                        else
                                          lineMenuButtons.current.delete(
                                            lineId
                                          );
                                      }}
                                      aria-label={`${lineName} 줄 메뉴`}
                                      className="rounded border border-gray-300 px-2 py-1 focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2"
                                    >
                                      ⋯
                                    </button>
                                  </DropdownMenuTrigger>
                                  <DropdownMenuContent align="start">
                                    <DropdownMenuItem
                                      onSelect={() =>
                                        chooseLine(
                                          lineId,
                                          'cancel',
                                          lineMenuButtons.current.get(lineId)
                                        )
                                      }
                                    >
                                      이 줄 취소
                                    </DropdownMenuItem>
                                    <DropdownMenuItem
                                      onSelect={() =>
                                        chooseLine(
                                          lineId,
                                          'line_composition',
                                          lineMenuButtons.current.get(lineId)
                                        )
                                      }
                                    >
                                      이 줄 상품 바꾸기
                                    </DropdownMenuItem>
                                    <DropdownMenuItem
                                      onSelect={() => setRecordsLine(lineId)}
                                    >
                                      이 줄 기록
                                    </DropdownMenuItem>
                                  </DropdownMenuContent>
                                </DropdownMenu>
                              </div>
                            )}
                          </td>
                        )}
                        <td className="p-2 font-medium text-gray-900">
                          {line.productName ??
                            variant?.masterName ??
                            line.variantId ??
                            '-'}
                        </td>
                        <td className="p-2 text-gray-600">{line.optionText}</td>
                        <td className="p-2 text-right">
                          {line.quantity ?? '-'}
                        </td>
                        <td className="p-2 text-right">
                          {formatWon(line.unitPrice)}
                        </td>
                        <td className="p-2 text-right">
                          {formatWon(line.totalPrice)}
                        </td>
                      </tr>
                      {management && lineMessage?.lineId === lineId && (
                        <tr>
                          <td
                            colSpan={6}
                            className="bg-amber-50 px-2 pb-2 text-xs text-amber-800"
                          >
                            <p role="status">{lineMessage?.text}</p>
                          </td>
                        </tr>
                      )}
                      {management && lineId && recordsLine === lineId && (
                        <tr>
                          <td colSpan={6}>
                            <CsLineRecords
                              orderId={order.id}
                              lineId={lineId}
                              lineName={lineName}
                              onClose={() => setRecordsLine(null)}
                            />
                          </td>
                        </tr>
                      )}
                      {almondDesignId && (
                        <tr className="border-b border-gray-100">
                          <td
                            colSpan={management ? 6 : 5}
                            className="px-2 pb-3"
                          >
                            <AlmondDesignPrintCard
                              designId={almondDesignId}
                              lineId={lineId}
                            />
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </section>
        </div>

        <div className={management ? 'flex min-w-0 flex-col gap-4' : 'min-w-0'}>
          <CsContactSection
            key={`${order.id}:${userId ?? ''}`}
            order={order}
            management={management}
            userId={userId}
            userLookupPending={userLookupPending}
            userLookupFailed={userLookupFailed}
            onRetryUserLookup={onRetryUserLookup}
            canUpdateDraft={() => latestUserId.current === userId}
            intakeRequest={
              intakeRequest?.orderId === order.id ? intakeRequest : undefined
            }
            onIntakeRequestHandled={(id) => {
              setIntakeRequest((current) =>
                current?.id === id ? undefined : current
              );
            }}
            requestedCaseId={requestedCaseId}
            initialDraft={drafts.current[order.id] ?? emptyCsDraft()}
            setDraft={setDraft}
            refreshDraft={() => setDraftRevision((revision) => revision + 1)}
            draftRevision={draftRevision}
            onRefresh={async () => {
              return refreshCsIntakeOrder(refetch, order.id);
            }}
          />
          {management && <RelatedOrders salesOrderId={order.id} />}
          {management && rightRail && (
            <div className="min-w-0">{rightRail}</div>
          )}
        </div>
      </div>
      <AlertDialog
        open={lineSwitch !== null}
        onOpenChange={(open) => {
          if (!open) setLineSwitch(null);
        }}
      >
        <AlertDialogContent
          onCloseAutoFocus={(event) => {
            const focusTarget = lineSwitchReturnFocus.current;
            lineSwitchReturnFocus.current = null;

            if (focusTarget?.isConnected) {
              event.preventDefault();
              window.requestAnimationFrame(() => focusTarget.focus());
            }
          }}
        >
          <AlertDialogHeader>
            <AlertDialogTitle>상품 줄을 바꿀까요?</AlertDialogTitle>
            <AlertDialogDescription>
              {selectedLineName ?? '현재 상품'}의 작성 중 내용을 버리고 다른
              상품 줄로 바꿉니다. 새 줄에서 미리보기를 다시 확인해야 합니다.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel autoFocus onClick={() => setLineSwitch(null)}>
              기존 줄 유지
            </AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                if (!lineSwitch) return;
                commitLine(
                  lineSwitch.lineId,
                  lineSwitch.action,
                  lineSwitch.opener
                );
                lineSwitchReturnFocus.current = null;
                setLineSwitch(null);
              }}
            >
              작성 내용 버리고 바꾸기
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
