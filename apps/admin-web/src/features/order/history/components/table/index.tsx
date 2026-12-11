// src/features/order/history/components/table/index.tsx
'use client';

import {
  bankRefundsForRow,
  useOrderBankRefunds,
} from '../../hooks/use-order-bank-refunds';
import { isPendingBankRefund } from '@/features/payments/components/refund-table/bank-refund';
import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useQueryClient } from '@tanstack/react-query';
import { Settings } from 'lucide-react';
import {
  ExistingLinesDialog,
  useExistingLinesFollowUp,
} from '@/features/order/line-composition/components/existing-lines-dialog';
import {
  matchingRowTarget,
  type LineCompositionTarget,
} from '@/features/order/line-composition/line-composition-view';
import {
  addedOrderNoOf,
  openOrderAddWindow,
} from '@/features/order/input/add-window/add-window';
import { InventoryMatchingDialog } from '@/features/order/matching/components/table/InventoryMatchingDialog';
import { cn } from '@/lib/utils/ui';
import dayjs from 'dayjs';
import { toast } from 'sonner';
import { useOrderHistoryFilter } from '../../contexts/filter.context';
import { buildQuery, PAGE_SIZE } from '../../utils/build-query';
import { optionTextOf } from '../../utils/option-text';
import { csManagementLink } from '../../utils/cs-management-link';
import { csLinesOf } from '../../utils/cs-lines';
import { useSalesOrderRows } from '../../hooks/use-order-rows';
import type { OrderLineRow } from '../../hooks/use-order-rows';
import {
  buildWorkRows,
  delayDaysOf,
  isHeldRow,
  isSentRow,
  isShipHeldRow,
  isShippedBox,
  splitBlockOf,
  type WorkRow,
} from '../../utils/work-rows';
import { matchingLineOf } from '../../utils/matching-line';
import { ChannelCell } from '@/components/common/channel-cell';
import {
  ActionCell,
  PeopleCell,
  ProductCell,
  ProgressCell,
  ShippingCell,
} from '../list/cells';
import { BulkDialog } from '../list/bulk-dialog';
import { ShipHoldDialog } from '../list/ship-hold-dialog';
import { BulkMenu, type BulkPick } from '../list/bulk-menu';
import { ExportMenu } from '../list/export-menu';
import { CsCell } from '../list/cs-cell';
import { CsDialog } from '../list/cs-dialog';
import { LIST_BUTTON, LIST_LINK } from '@/components/common/list-styles';
import { InvoiceDialog } from '../list/invoice-dialog';
import { DirectDeliveryDialog } from '@/features/order/one-order-direct/direct-delivery-dialog';
import { useDirectDeliveryTakeover } from '@/lib/services/orders/direct-delivery';
import {
  MatchingKeywordDialog,
  StockMatchingDialog,
} from '../list/matching-dialogs';
import { OrderInputDialog } from '../list/order-input-dialog';
import {
  carrierTrackingUrl,
  CompositionDialog,
  TrackingDialog,
} from '../list/row-info-dialogs';
import { SmsDialog } from '../list/sms-dialog';
import {
  BoxSplitDialog,
  EvenSplitDialog,
  QuantitySplitDialog,
} from '../list/split-dialog';
import { WorkLogDialog } from '../list/work-log-dialog';
import { ProductThumbnailCell } from '@/components/table/table-cells/product-thumbnail-cell';
import {
  useAdminCancelSalesOrder,
  useAdminManualRefundComplete,
  useChangeAllocationTier,
  useShipHold,
  useCreateSalesOrder,
  useRecallShipment,
  useRegisterManualWaybill,
  useSplitShipment,
  useUpdateSalesOrderMemo,
  useVoidWaybill,
} from '@/lib/services/orders';
import { useOperatorNames } from '@/features/order/fulfillments/detail/operation-operator';
import { useOrderWorkView } from '@/lib/services/orders/order-work-view';
import { useAssignLineComposition } from '@/lib/services/orders/line-composition';
import { useDownloadSalesOrderExport } from '@/lib/services/orders/sales-order-exports';
import {
  useChangeMatchingStrategy,
  useResolveMatching,
  useUpsertVariantMatching,
} from '@/lib/services/matching';
import { useSendSmsGateMessage } from '@/lib/services/sms-gate';
import type { OrderLineDto } from '@/lib/types/dto/matching';
import { usePermissionCheck } from '@/hooks/use-permission';
import { MergedDataTable } from '@/components/common/merged-data-table';
import type { MergedTableColumn } from '@/components/common/merged-data-table';
import { Table } from '@/components/admin-ui-experimental/common/table/table';
import { SearchScopeNotice } from '@/components/common/search-scope-notice';
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';

import { MemoModal } from '../modals/memo-modal';
import { CancelOrderModal } from '../modals/cancel-order-modal';
import { RequestReturnDialog } from '@/features/cs/return-exchange/components/request-return-dialog';
import { useRequestCustomerReturn } from '@/lib/services/customer-returns';
import { ManualRefundCompleteModal } from '../modals/manual-refund-complete-modal';

const HIDEABLE_COLUMNS = [
  { key: 'imageUrl', label: '이미지' },
  { key: 'shippingFee', label: '배송방법' },
  { key: 'progress', label: '진행현황' },
  { key: 'csStatus', label: 'C/S상태' },
];
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const HIDDEN_COLUMNS_KEY = 'order-history:hidden-columns';

export default function OrderTable() {
  // 쪽(0부터)은 주소와 함께 필터 맥락이 들고, 검색하면 첫 쪽으로 돌아간다
  const { filter, setFilter, searchToken, page, setPage } =
    useOrderHistoryFilter();

  const queryObj = useMemo(
    () => ({ ...buildQuery(filter, page), _t: searchToken }),
    [filter, page, searchToken]
  );
  const exportFilter = useMemo(() => {
    const { limit: _limit, offset: _offset, ...rest } = buildQuery(filter, 0);

    return rest;
  }, [filter]);
  const {
    data,
    isInitialLoading,
    isFetching,
    total,
    lineTotal,
    pageCount,
    keywordScope,
    listFailed,
    listRetrying,
    listSettled,
    refetchList,
  } = useSalesOrderRows(queryObj);

  // 구분·키워드·환불이슈·기간 필터와 페이지네이션 모두 서버가 처리 → 클라이언트 필터/슬라이스 없음.
  // 한 페이지 = 주문 ≤ PAGE_SIZE (라인 rowspan 병합은 테이블이 처리).
  const items = data?.items;
  const rows: OrderLineRow[] = useMemo(() => items ?? [], [items]);
  const countUnknown = listFailed && rows.length === 0;

  // 주소에 남은 쪽이 지금 결과보다 뒤면(그사이 줄었으면) 마지막 쪽으로 옮긴다. 지금 조건의 목록을 다 받은 뒤에만.
  useEffect(() => {
    const last = Math.max(0, pageCount - 1);
    if (listSettled && !listFailed && page > last) {
      setPage(last);
    }
  }, [listSettled, listFailed, page, pageCount, setPage]);
  const bankRefunds = useOrderBankRefunds(rows);

  /* 모달 상태 */
  const [showMemoModal, setShowMemoModal] = useState(false);
  const [hiddenColumns, setHiddenColumns] = useState<Set<string>>(new Set());
  // 서버 렌더와 첫 화면을 맞추려고 저장값은 마운트 뒤에 읽는다
  useEffect(() => {
    try {
      const saved = localStorage.getItem(HIDDEN_COLUMNS_KEY);
      if (saved) setHiddenColumns(new Set(JSON.parse(saved) as string[]));
    } catch {}
  }, []);
  const toggleColumn = (key: string, visible: boolean) => {
    setHiddenColumns((prev) => {
      const next = new Set(prev);
      if (visible) next.delete(key);
      else next.add(key);
      try {
        localStorage.setItem(HIDDEN_COLUMNS_KEY, JSON.stringify([...next]));
      } catch {}
      return next;
    });
  };
  const [showCancelModal, setShowCancelModal] = useState(false);
  const [showManualRefundModal, setShowManualRefundModal] = useState(false);
  const [selectedOrder, setSelectedOrder] = useState<OrderLineRow | null>(null);
  // 반품 접수는 열린 동안에만 대화상자를 그린다 — request_id 를 열 때마다 새로 만들기 위해
  const [returnOrderId, setReturnOrderId] = useState<string | null>(null);
  const { canRun } = usePermissionCheck();
  const canCancelOrder = canRun(useAdminCancelSalesOrder);
  const canWriteMemo = canRun(useUpdateSalesOrderMemo);
  const canMatch = canRun(
    useResolveMatching,
    useUpsertVariantMatching,
    useChangeMatchingStrategy
  );
  const canCompose = canRun(useAssignLineComposition);
  const canSplit = canRun(useSplitShipment);
  const canAddOrder = canRun(useCreateSalesOrder);
  const canSms = canRun(useSendSmsGateMessage);
  const canShipHold = canRun(useShipHold);
  const canInvoice = canRun(useRegisterManualWaybill);
  const canDirect = canRun(useDirectDeliveryTakeover);
  const canReturn = canRun(useRequestCustomerReturn);

  const orderIds = useMemo(
    () => [...new Set(rows.map((r) => r.orderId))],
    [rows]
  );
  const workView = useOrderWorkView(orderIds, { seededByList: true });
  const workReady = workView.ready && listSettled;
  const workRows = useMemo(
    () => buildWorkRows(rows, workView.works),
    [rows, workView.works]
  );

  const [csKey, setCsKey] = useState<string | null>(null);
  const firstByOrder = useMemo(
    () =>
      new Map(
        workRows.filter((r) => r.isFirstOfOrder).map((r) => [r.orderId, r])
      ),
    [workRows]
  );
  const csRow = workRows.find((r) => r.workKey === csKey);
  const actorIds = useMemo(
    () => [
      ...new Set(
        workRows.flatMap((r) =>
          (r.work?.csRecords ?? []).flatMap((c) =>
            c.actorId && UUID.test(c.actorId) ? [c.actorId] : []
          )
        )
      ),
    ],
    [workRows]
  );
  const operatorName = useOperatorNames(actorIds);

  const [selectedKeys, setSelectedKeys] = useState<Set<string>>(new Set());
  // 화면에 없는 줄은 고른 것으로 치지 않는다
  const selectedRows = workRows.filter((r) => selectedKeys.has(r.workKey));
  const [bulk, setBulk] = useState<{ pick: BulkPick; rows: WorkRow[] } | null>(
    null
  );
  const [splitting, setSplitting] = useState<{
    kind: 'even' | 'quantity' | 'box';
    row: WorkRow;
  } | null>(null);
  const [info, setInfo] = useState<{
    kind: 'composition' | 'tracking' | 'input' | 'log' | 'invoice' | 'direct';
    row: WorkRow;
  } | null>(null);
  const [matchingLine, setMatchingLine] = useState<OrderLineDto | null>(null);
  const [otherMatchingLine, setOtherMatchingLine] =
    useState<OrderLineDto | null>(null);
  const [composing, setComposing] = useState<{
    target: LineCompositionTarget;
    optionText: string;
  } | null>(null);
  const followUp = useExistingLinesFollowUp();
  const queryClient = useQueryClient();
  const refreshOrders = () =>
    void queryClient.invalidateQueries({ queryKey: ['sales-orders'] });

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      const orderNo = addedOrderNoOf(event);

      if (!orderNo) {
        return;
      }

      toast.success(`주문 ${orderNo}을 저장했습니다.`);
      void queryClient.invalidateQueries({ queryKey: ['sales-orders'] });
    };

    window.addEventListener('message', onMessage);

    return () => window.removeEventListener('message', onMessage);
  }, [queryClient]);

  const canPick = (pick: BulkPick) => {
    switch (pick) {
      case 'waybill':
        return canRun(useVoidWaybill);
      case 'recall':
        return canRun(useRecallShipment);
      case 'cancel':
      case 'soldout':
        return canCancelOrder;
      case 'sms':
        return canRun(useSendSmsGateMessage);
      case 'shiphold':
      case 'shipunhold':
        return canShipHold;
      default:
        return canRun(useChangeAllocationTier);
    }
  };

  const openBulk = (pick: BulkPick) => {
    if (selectedRows.length === 0) {
      toast.error('항목을 선택해 주세요.');

      return;
    }

    if (pick !== 'sms' && !workReady) {
      toast.error('상자 정보를 확인하는 중입니다. 잠시 뒤 다시 눌러 주세요.');

      return;
    }

    setBulk({ pick, rows: selectedRows });
  };

  /* 컬럼 정의 */
  const columns: MergedTableColumn<WorkRow>[] = useMemo(
    () => [
      {
        key: 'orderDate',
        label: '주문일자',
        width: '84px',
        render: (_, r) => (
          <span className="whitespace-nowrap">
            {dayjs(r.orderDate).format('YYYY-MM-DD')}
            {delayDaysOf(r, new Date()) > 0 && (
              <span className="block text-[#ff7300]">
                ({delayDaysOf(r, new Date())}일지연)
              </span>
            )}
            {isHeldRow(r) && (
              <span className="block font-bold text-[#595f69]">할당제외</span>
            )}
          </span>
        ),
      },
      {
        key: 'channel',
        label: '판매처',
        width: '78px',
        render: (_, r) => (
          <ChannelCell channel={r.channel} vendorName={r.manualVendorName} />
        ),
      },
      {
        key: 'orderNo',
        label: '주문번호\n연락처',
        width: '114px',
        render: (_, r) => {
          const csLink = csManagementLink(r.orderId, r.orderNo, r.lineId);

          return (
            <>
              <Link
                href={csLink.href}
                title={
                  csLink.hasLineTarget
                    ? 'CS 작업대에서 해당 상품 보기'
                    : 'CS 작업대에서 상품 선택'
                }
                aria-label={`${r.orderNo} CS 작업대 ${csLink.hasLineTarget ? '해당 상품 보기' : '상품 선택'}`}
                className={cn(
                  LIST_LINK,
                  'focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2'
                )}
              >
                {r.orderNo}
              </Link>
              {r.phone &&
                (canSms ? (
                  <button
                    type="button"
                    className={cn(LIST_LINK, 'mt-5')}
                    title="문자전송"
                    onClick={() => setBulk({ pick: 'sms', rows: [r] })}
                  >
                    {r.phone}
                  </button>
                ) : (
                  <div className="mt-5 text-[#1d4f91]">{r.phone}</div>
                ))}
            </>
          );
        },
      },
      {
        key: 'productName',
        label: '상품',
        render: (_, r) => (
          <ProductCell
            row={r}
            ready={workReady}
            canMatch={canMatch}
            canCompose={canCompose}
            onMatch={() => setMatchingLine(matchingLineOf(r))}
            onCompose={() =>
              setComposing({
                target: matchingRowTarget(matchingLineOf(r)),
                optionText: optionTextOf(r),
              })
            }
            onHistory={() => setInfo({ kind: 'composition', row: r })}
          />
        ),
      },
      {
        key: '_actions',
        label: '기능',
        width: '106px',
        render: (_, r) => (
          <ActionCell
            row={r}
            ready={workReady}
            canAdd={canAddOrder}
            canSplit={canSplit}
            onView={() => setInfo({ kind: 'input', row: r })}
            onAdd={() => openOrderAddWindow(r.orderId, r.lineId)}
            onSplit={() => setSplitting({ kind: 'even', row: r })}
            onLog={() => setInfo({ kind: 'log', row: r })}
          />
        ),
      },
      {
        key: 'imageUrl',
        label: '이미지',
        width: '80px',
        render: (_, r) => (
          <div
            className={cn(
              'mx-auto w-fit border border-[#aaa] bg-white p-px',
              r.imageUrl && 'cursor-pointer'
            )}
            onClick={(e) => {
              const src = e.currentTarget.querySelector('img')?.src;

              if (src && r.imageUrl) {
                e.stopPropagation();
                window.open(
                  src,
                  'ImagePreview',
                  'width=300,height=450,scrollbars=yes,resizable=yes'
                );
              }
            }}
          >
            <ProductThumbnailCell thumbnail={r.imageUrl} />
          </div>
        ),
      },
      {
        key: 'quantity',
        label: '수량',
        width: '44px',
        render: (_, r) => {
          const text = r.boxQuantity?.toLocaleString() ?? '일부';
          const block = workReady ? splitBlockOf(r) : '상자 정보 확인 중';

          return canSplit ? (
            <button
              type="button"
              className={LIST_LINK}
              disabled={block !== null}
              title={block ?? '주문 분리하기'}
              onClick={() => setSplitting({ kind: 'quantity', row: r })}
            >
              {text}
            </button>
          ) : (
            <span className="text-[#1d4f91]">{text}</span>
          );
        },
      },
      {
        key: 'totalPrice',
        label: '금액',
        width: '76px',
        render: (_, r) =>
          r.boxAmount != null ? `${r.boxAmount.toLocaleString()}원` : '-',
      },
      {
        key: 'customerName',
        label: '주문자 / 수령자',
        width: '112px',
        merged: true,
        render: (_, r) => (
          <PeopleCell
            row={r}
            onTrack={() => {
              const url = carrierTrackingUrl(r);

              if (url) {
                window.open(
                  url,
                  'popup_trace',
                  'width=800,height=800,scrollbars=yes'
                );
              } else {
                setInfo({ kind: 'tracking', row: r });
              }
            }}
            onReturn={
              canReturn &&
              r.channel === 'medusa' &&
              r.orderStatus !== 'cancelled' &&
              isSentRow(r)
                ? () => setReturnOrderId(r.channelOrderId)
                : null
            }
          />
        ),
      },
      {
        key: 'shippingFee',
        label: '배송방법',
        width: '72px',
        merged: true,
        render: (_, r) => (
          <ShippingCell
            row={r}
            ready={workReady}
            canSplit={canSplit}
            onSplit={() => setSplitting({ kind: 'box', row: r })}
          />
        ),
      },
      {
        key: 'progress',
        label: '진행현황',
        width: '90px',
        render: (_, r) => (
          <ProgressCell
            row={r}
            onInvoice={
              !workReady || !r.box || isShippedBox(r.box)
                ? null
                : r.box.supplierBox
                  ? canDirect
                    ? () => setInfo({ kind: 'direct', row: r })
                    : null
                  : canInvoice
                    ? () => setInfo({ kind: 'invoice', row: r })
                    : null
            }
            onHold={
              !r.box?.supplierBox &&
              workReady &&
              canShipHold &&
              r.box &&
              !isSentRow(r)
                ? () =>
                    setBulk({
                      pick: isShipHeldRow(r) ? 'shipunhold' : 'shiphold',
                      rows: [r],
                    })
                : null
            }
          />
        ),
      },
      {
        key: 'csStatus',
        label: 'C/S상태',
        width: '116px',
        render: (_, r) => (
          <CsCell
            lines={csLinesOf(
              r,
              firstByOrder.get(r.orderId) ?? r,
              bankRefundsForRow(r, bankRefunds.data ?? []).some(
                isPendingBankRefund
              )
            )}
            operatorName={operatorName}
            onOpen={() => setCsKey(r.workKey)}
          />
        ),
      },
    ],
    [
      bankRefunds.data,
      canAddOrder,
      canCompose,
      canDirect,
      canShipHold,
      canInvoice,
      canMatch,
      canReturn,
      canSms,
      canSplit,
      firstByOrder,
      operatorName,
      workReady,
    ]
  );

  return (
    <>
      <div className="bg-white px-3 pb-3">
        <div className="mb-1.5 flex flex-wrap items-center gap-1.5 text-[13px]">
          <div className="flex h-8 border border-[#ccc] leading-[30px]">
            <span className="border-r border-[#ccc] bg-[#eee] px-3">총</span>
            {/* 못 불러온 목록의 건수는 0 이 아니라 모름이다 */}
            <span className="border-r border-[#ccc] px-3">
              {countUnknown
                ? '-'
                : `${total.toLocaleString()}건 · ${lineTotal.toLocaleString()}상품`}
            </span>
            <span className="bg-[#eee] px-3">선택 {selectedRows.length}건</span>
          </div>
          <BulkMenu canPick={canPick} onPick={openBulk} />
          {canRun(useDownloadSalesOrderExport) && (
            <ExportMenu
              selected={{
                orderIds: [...new Set(selectedRows.map((r) => r.orderId))],
                lineIds: [...new Set(selectedRows.map((r) => r.lineId))],
              }}
              filter={exportFilter}
            />
          )}
          {isFetching && <span className="text-xs text-gray-500">갱신 중</span>}
          <SearchScopeNotice
            active={
              listSettled && !listFailed && filter.keywordType === '통합검색'
            }
            keyword={filter.keyword}
            scope={keywordScope}
          />
          {filter.type === 'pending' && (
            <span className="text-xs font-bold text-gray-700">
              미확정 주문만 표시 중
            </span>
          )}
          {filter.type === 'all' && filter.excludeTerminal && (
            <span className="text-xs text-gray-500">취소/타임아웃 제외 중</span>
          )}
          {filter.refundIssueOnly && (
            <span className="text-xs font-bold text-gray-700">
              환불 결정 전·실패 주문만 표시 중
            </span>
          )}
          <div className="ml-auto flex gap-1.5">
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button type="button" className={LIST_BUTTON}>
                  <Settings className="size-4" />
                  사용자정의설정
                  {hiddenColumns.size > 0 && ` (${hiddenColumns.size}개 숨김)`}
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuLabel className="text-xs text-gray-500">
                  보이는 칸
                </DropdownMenuLabel>
                {HIDEABLE_COLUMNS.map((c) => (
                  <DropdownMenuCheckboxItem
                    key={c.key}
                    checked={!hiddenColumns.has(c.key)}
                    onCheckedChange={(v) => toggleColumn(c.key, v === true)}
                    onSelect={(e) => e.preventDefault()}
                  >
                    {c.label}
                  </DropdownMenuCheckboxItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
            <select
              aria-label={
                filter.preparation
                  ? '정렬방법 (송장 출력 순서로 보입니다)'
                  : '정렬방법'
              }
              title={
                filter.preparation ? '송장 출력 순서로 보입니다' : undefined
              }
              disabled={!!filter.preparation}
              className="h-8 border border-[#bbb] bg-white px-2 disabled:cursor-not-allowed disabled:bg-[#f3f3f3] disabled:text-[#999]"
              value={filter.sort}
              onChange={(e) => {
                setFilter({
                  sort: e.target.value === 'oldest' ? 'oldest' : 'newest',
                });
                setPage(0);
              }}
            >
              <option value="newest">최신 주문순</option>
              <option value="oldest">오래된 주문순</option>
            </select>
          </div>
        </div>

        {workView.failed && (
          <div
            role="alert"
            className="mb-2 flex flex-wrap items-center gap-3 border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700"
          >
            재고·송장 정보를 불러오지 못했습니다.
            <button
              type="button"
              className={LIST_BUTTON}
              onClick={() => void workView.refetch()}
            >
              다시 시도
            </button>
          </div>
        )}

        {listFailed && (
          <div
            role="alert"
            className="mb-2 flex flex-wrap items-center gap-3 rounded border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700"
          >
            <span>
              주문 목록을 불러오지 못했어요.
              {rows.length > 0 && ' 아래는 이전에 불러온 목록이에요.'}
            </span>
            <button
              type="button"
              className="h-8 rounded border border-red-300 bg-white px-3 text-sm hover:bg-red-100 disabled:opacity-50"
              disabled={listRetrying}
              onClick={() => refetchList()}
            >
              {listRetrying ? '다시 불러오는 중…' : '다시 시도'}
            </button>
          </div>
        )}

        {/* 테이블 */}
        <MergedDataTable<WorkRow>
          data={workRows}
          columns={columns.filter((c) => !hiddenColumns.has(String(c.key)))}
          rowKey="workKey"
          groupKey="boxKey"
          selectable
          selectedRowKeys={selectedKeys}
          onSelectedRowKeysChange={setSelectedKeys}
          renderUnderCheckbox={(r) => <div className="mt-0.5">{r.rowSeq}</div>}
          stickyHeader
          emptyMessage={
            listFailed
              ? '주문을 불러오지 못했어요.'
              : '이 조건에 맞는 주문이 없어요.'
          }
          className="p-0"
          loading={isInitialLoading}
          isFetching={false}
          getRowClassName={(r) =>
            cn(
              r.zebra && 'bg-[#ecf5ff]',
              r.orderStatus === 'cancelled' &&
                !bankRefundsForRow(r, bankRefunds.data ?? []).some(
                  isPendingBankRefund
                ) &&
                'text-[#999]'
            )
          }
        />

        {/* 페이지네이션 - DataTable과 동일한 방식. 못 불러온 목록엔 건수를 보이지 않는다 */}
        {!countUnknown && (
          <Table.Pagination
            count={total}
            pageSize={PAGE_SIZE}
            pageIndex={page}
            pageCount={pageCount}
            canPreviousPage={page > 0}
            canNextPage={page < pageCount - 1}
            previousPage={() => setPage((p) => Math.max(0, p - 1))}
            nextPage={() => setPage((p) => Math.min(pageCount - 1, p + 1))}
            goPage={(idx) => setPage(idx)}
          />
        )}
      </div>

      {showMemoModal && selectedOrder && (
        <MemoModal
          order={selectedOrder}
          onClose={() => setShowMemoModal(false)}
        />
      )}
      <CancelOrderModal
        order={selectedOrder}
        open={showCancelModal}
        onOpenChange={setShowCancelModal}
      />
      {canRun(useAdminManualRefundComplete) && (
        <ManualRefundCompleteModal
          order={selectedOrder}
          open={showManualRefundModal}
          onOpenChange={setShowManualRefundModal}
        />
      )}
      {csRow && (
        <CsDialog
          row={csRow}
          rows={workRows.filter((r) => r.orderId === csRow.orderId)}
          bankRefunds={bankRefunds.data ?? []}
          operatorName={operatorName}
          canCancelOrder={canCancelOrder}
          canWriteMemo={canWriteMemo}
          onMemo={(r) => {
            setCsKey(null);
            setSelectedOrder(r);
            setShowMemoModal(true);
          }}
          onCancel={(r) => {
            setCsKey(null);
            setSelectedOrder(r);
            setShowCancelModal(true);
          }}
          onManualRefund={(r) => {
            setCsKey(null);
            setSelectedOrder(r);
            setShowManualRefundModal(true);
          }}
          onClose={() => setCsKey(null)}
        />
      )}
      {returnOrderId && (
        <RequestReturnDialog
          orderId={returnOrderId}
          onClose={() => setReturnOrderId(null)}
        />
      )}
      {bulk?.pick === 'sms' && (
        <SmsDialog rows={bulk.rows} onClose={() => setBulk(null)} />
      )}
      {(bulk?.pick === 'shiphold' || bulk?.pick === 'shipunhold') && (
        <ShipHoldDialog
          release={bulk.pick === 'shipunhold'}
          rows={bulk.rows}
          onClose={() => setBulk(null)}
          onDone={() => setSelectedKeys(new Set())}
        />
      )}
      {bulk &&
        bulk.pick !== 'sms' &&
        bulk.pick !== 'shiphold' &&
        bulk.pick !== 'shipunhold' && (
          <BulkDialog
            action={bulk.pick}
            rows={bulk.rows}
            onClose={() => setBulk(null)}
            onDone={() => setSelectedKeys(new Set())}
          />
        )}
      {splitting?.kind === 'even' && (
        <EvenSplitDialog
          row={splitting.row}
          onClose={() => setSplitting(null)}
        />
      )}
      {splitting?.kind === 'quantity' && (
        <QuantitySplitDialog
          row={splitting.row}
          onClose={() => setSplitting(null)}
        />
      )}
      {splitting?.kind === 'box' && (
        <BoxSplitDialog
          row={splitting.row}
          rows={workRows.filter((r) => r.boxKey === splitting.row.boxKey)}
          onClose={() => setSplitting(null)}
        />
      )}
      {info?.kind === 'input' && (
        <OrderInputDialog
          row={info.row}
          rows={workRows.filter((r) => r.orderId === info.row.orderId)}
          onClose={() => setInfo(null)}
        />
      )}
      {info?.kind === 'log' && (
        <WorkLogDialog order={info.row} onClose={() => setInfo(null)} />
      )}
      {info?.kind === 'invoice' && (
        <InvoiceDialog row={info.row} onClose={() => setInfo(null)} />
      )}
      {info?.kind === 'direct' && info.row.box && (
        <DirectDeliveryDialog
          shipmentId={info.row.box.shipmentId}
          orderText={`#${info.row.orderNo}`}
          onClose={() => setInfo(null)}
        />
      )}
      {info?.kind === 'composition' && (
        <CompositionDialog row={info.row} onClose={() => setInfo(null)} />
      )}
      {info?.kind === 'tracking' && (
        <TrackingDialog row={info.row} onClose={() => setInfo(null)} />
      )}
      {matchingLine && (
        <MatchingKeywordDialog
          key={matchingLine.id}
          line={matchingLine}
          onSaved={() => {
            refreshOrders();
            void followUp.check(matchingLine.variantId);
          }}
          onOther={() => {
            setOtherMatchingLine(matchingLine);
            setMatchingLine(null);
          }}
          onClose={() => setMatchingLine(null)}
        />
      )}
      <InventoryMatchingDialog
        isOpen={otherMatchingLine !== null}
        line={otherMatchingLine}
        onSaved={(variantId) => {
          refreshOrders();
          void followUp.check(variantId);
        }}
        onClose={() => setOtherMatchingLine(null)}
      />
      {followUp.state && (
        <ExistingLinesDialog
          key={followUp.state.variantId}
          state={followUp.state}
          onClose={() => {
            followUp.close();
            refreshOrders();
          }}
        />
      )}
      {composing && (
        <StockMatchingDialog
          key={composing.target.salesOrderLineId}
          target={composing.target}
          optionText={composing.optionText}
          onSaved={refreshOrders}
          onClose={() => setComposing(null)}
        />
      )}
    </>
  );
}
