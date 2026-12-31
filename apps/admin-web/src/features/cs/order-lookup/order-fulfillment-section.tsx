'use client';

import { useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import dynamic from 'next/dynamic';
import Link from 'next/link';
import { Can } from '@/components/auth/can';
import {
  CS_FORM_TABLE,
  CS_TITLE,
  LIST_LINK,
  LIST_SMALL,
} from '@/components/common/list-styles';
import { Button } from '@/components/ui/button';
import {
  FoStatusBadge,
  foStatusLabel,
} from '@/components/table/table-cells/fulfillment/fo-status-cell';
import { shipmentStatusLabel } from '@/features/order/fulfillments/detail/fulfillment-labels';
import { PendingRequestNotice } from '@/features/order/fulfillments/detail/pending-request-notice';
import {
  forgetPending,
  usePendingRequests,
  type PendingRequest,
} from '@/features/order/fulfillments/detail/shipment-action-pending';
import { fulfillmentDetailHref } from '@/features/order/fulfillments/template/detail-href';
import { AllocationTierBadge } from '@/features/order/allocation-tier/allocation-tier-badge';
import { stockGivenText } from '@/features/order/allocation-tier/allocation-tier-copy';
import {
  AllocationTierDialog,
  type AllocationTierDialogTarget,
} from '@/features/order/allocation-tier/allocation-tier-dialog';
import { AllocationTierMenu } from '@/features/order/allocation-tier/allocation-tier-menu';
import { lookupTierMenu } from '@/features/order/allocation-tier/tier-menu-placement';
import { useReadGate } from '@/features/main/read-gate';
import { useChangeAllocationTier } from '@/lib/services/orders/mutations';
import { useShipHold } from '@/lib/services/orders/mutations';
import { orderQueryKeys } from '@/lib/services/orders/query-keys';
import { usePermissions } from '@/hooks/use-permission';
import { CsShipHoldDialog } from './cs-ship-hold-dialog';
import {
  useConsolidationProgress,
  useFulfillmentShipments,
  useShipmentDetail,
} from '@/lib/services/orders/queries';
import { StockHoldStatus } from '@/features/order/stock-hold/stock-hold-status';
import { waybillVoidLockReason } from '@/features/order/fulfillments/detail/waybill-void-lock';
import type { ShipmentAdminSummary } from '@/lib/types/dto/fulfillment';
import { canStartFulfillmentWork } from './fulfillment-work-policy';
import type { OrderActionReadinessView } from './order-action-readiness.client';
import { readinessReason } from './order-action-readiness-copy';
import { OrderShortageNotice } from './order-shortage-notice';

// 이력 창은 주문 이력 표 모듈에 있다 — 누를 때만 불러온다
const BusinessTimelineModal = dynamic(
  () =>
    import('@/features/order/history/components/table/business-timeline-modal').then(
      (m) => m.BusinessTimelineModal
    ),
  { ssr: false }
);

type SectionVariant = 'card' | 'list';
export type FulfillmentDialogState = { labels: string[]; unsettled: boolean };
export type FulfillmentWorkAction =
  | 'split'
  | 'consolidate'
  | 'direct_delivery'
  | 'recall'
  | 'void';

const FULFILLMENT_WORK_BUTTONS = [
  ['split', '분할', 'fulfillment.warehouse.operate', '창고 출고 작업'],
  ['consolidate', '묶음', 'fulfillment.shipment.consolidate', '상자 묶음'],
  [
    'direct_delivery',
    '공급처 직배송',
    'fulfillment.order.write',
    '출고주문 변경',
  ],
  ['recall', '출고 되돌리기', 'fulfillment.dispatch.recall', '출고 되돌리기'],
  ['void', '송장 무효', 'fulfillment.shipment.reopen', '송장 무효'],
] as const;

const LOOK = {
  card: {
    line: 'text-xs',
    link: 'rounded text-primary underline focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2',
    muted: 'text-xs text-gray-500',
    note: 'text-sm text-gray-500',
    boxPrefix: '상자 ',
  },
  list: {
    line: '',
    link: LIST_LINK,
    muted: 'text-[#666]',
    note: 'text-[#666]',
    boxPrefix: '',
  },
} satisfies Record<
  SectionVariant,
  {
    line: string;
    link: string;
    muted: string;
    note: string;
    boxPrefix: string;
  }
>;

function RetryButton({
  variant,
  onRetry,
}: {
  variant: SectionVariant;
  onRetry: () => void;
}) {
  if (variant === 'list') {
    return (
      <button type="button" className={LIST_SMALL} onClick={onRetry}>
        다시 시도
      </button>
    );
  }

  return (
    <Button type="button" variant="outline" size="sm" onClick={onRetry}>
      다시 시도
    </Button>
  );
}

function FulfillmentShipments({
  fo,
  orderId,
  orderNo,
  variant,
  onStartIntake,
  onSelectFulfillment,
  activeFulfillmentPendingKey,
  readiness,
  onReadinessChanged,
  onDialogStateChange,
}: {
  fo: { id: string };
  orderId: string;
  orderNo: string;
  variant: SectionVariant;
  onStartIntake?: (reason: 'standard' | 'order_edit' | 'other') => void;
  onSelectFulfillment?: (
    action: FulfillmentWorkAction,
    shipmentId: string,
    opener: HTMLButtonElement,
    replacingPendingKey?: string
  ) => void;
  activeFulfillmentPendingKey?: string | null;
  readiness?: OrderActionReadinessView;
  onReadinessChanged?: () => void;
  onDialogStateChange?: (state: FulfillmentDialogState) => void;
}) {
  const gate = useReadGate(['fulfillment.shipment.read']);
  const query = useFulfillmentShipments(fo.id, { enabled: gate.enabled });

  if (!gate.enabled) return null;

  const body = (
    <ShipmentLines
      fo={fo}
      orderId={orderId}
      orderNo={orderNo}
      variant={variant}
      onStartIntake={onStartIntake}
      onSelectFulfillment={onSelectFulfillment}
      activeFulfillmentPendingKey={activeFulfillmentPendingKey}
      readiness={readiness}
      onReadinessChanged={onReadinessChanged}
      onDialogStateChange={onDialogStateChange}
      query={query}
    />
  );

  if (variant === 'card') return body;

  return (
    <tr>
      <th scope="row">상자</th>
      <td>{body}</td>
    </tr>
  );
}

type CsPendingRequest = PendingRequest & {
  action: 'split' | 'recall' | 'waybill_void';
};

function CsPendingRequestNotice({
  request,
  foId,
  onSelect,
}: {
  request: CsPendingRequest;
  foId: string;
  onSelect: (
    action: FulfillmentWorkAction,
    shipmentId: string,
    opener: HTMLButtonElement,
    replacingPendingKey?: string
  ) => void;
}) {
  const access = usePermissions();
  const detail = useShipmentDetail(request.shipmentId);
  const consolidation = useConsolidationProgress(
    request.action === 'waybill_void' ? request.shipmentId : ''
  );
  const action = request.action === 'waybill_void' ? 'void' : request.action;
  const permission = FULFILLMENT_WORK_BUTTONS.find(
    ([work]) => work === action
  )?.[2];
  const shipment = detail.data;
  const belongsToOrder =
    shipment?.lines.some((line) => line.fulfillmentOrderId === foId) ?? false;
  const voidLockedReason =
    request.action === 'waybill_void' && shipment
      ? waybillVoidLockReason(consolidation, shipment.id)
      : null;
  const canRedo =
    access.status === 'ready' &&
    !!permission &&
    access.permissions.has(permission) &&
    !detail.isPending &&
    !detail.isError &&
    !!shipment &&
    shipment.id === request.shipmentId &&
    belongsToOrder &&
    canStartFulfillmentWork(action, shipment, voidLockedReason);

  return (
    <PendingRequestNotice
      request={request}
      recordLocation="상자 상세"
      canRedo={canRedo}
      onDismiss={() => forgetPending(request.idempotencyKey)}
      onRedo={(opener) =>
        onSelect(action, request.shipmentId, opener, request.idempotencyKey)
      }
    />
  );
}

function CsPendingShipmentRequests({
  shipments,
  foId,
  activePendingKey,
  onSelect,
}: {
  shipments: ShipmentAdminSummary[];
  foId: string;
  activePendingKey?: string | null;
  onSelect: (
    action: FulfillmentWorkAction,
    shipmentId: string,
    opener: HTMLButtonElement,
    replacingPendingKey?: string
  ) => void;
}) {
  const pending = usePendingRequests();
  const shipmentIds = new Set(shipments.map((shipment) => shipment.id));
  const requests = pending.filter(
    (request): request is CsPendingRequest =>
      shipmentIds.has(request.shipmentId) &&
      request.idempotencyKey !== activePendingKey &&
      ['split', 'recall', 'waybill_void'].includes(request.action)
  );

  if (requests.length === 0) return null;

  return (
    <div className="space-y-2">
      {requests.map((request) => (
        <CsPendingRequestNotice
          key={request.idempotencyKey}
          request={request}
          foId={foId}
          onSelect={onSelect}
        />
      ))}
    </div>
  );
}

function FulfillmentWorkButtons({
  box,
  boxCount,
  onSelect,
  mutedClass,
}: {
  box: ShipmentAdminSummary;
  boxCount: number;
  onSelect: (
    action: FulfillmentWorkAction,
    shipmentId: string,
    opener: HTMLButtonElement
  ) => void;
  mutedClass: string;
}) {
  const access = usePermissions();
  const active = !['canceled', 'superseded'].includes(box.status);
  const detail = useShipmentDetail(active ? box.id : '');
  const hasRegisteredWaybill = detail.data?.waybills.some(
    (waybill) => waybill.status === 'registered'
  );
  const consolidation = useConsolidationProgress(
    active && hasRegisteredWaybill ? box.id : ''
  );

  if (!active) return null;
  if (access.status === 'loading') {
    return <span className={mutedClass}>권한을 확인하는 중이에요.</span>;
  }
  if (access.status === 'error') {
    return (
      <span className={mutedClass}>
        권한을 확인하지 못했어요. 새로고침해 주세요.
      </span>
    );
  }
  if (detail.isPending) {
    return <span className={mutedClass}>상자 작업을 확인하는 중이에요.</span>;
  }
  if (detail.isError || !detail.data || detail.data.id !== box.id) {
    return (
      <span className={mutedClass}>
        상자 작업을 확인하지 못했어요. 새로고침해 주세요.
      </span>
    );
  }

  const shipment = detail.data;
  const voidLockedReason = waybillVoidLockReason(consolidation, shipment.id);

  return (
    <>
      {FULFILLMENT_WORK_BUTTONS.filter(([action]) =>
        canStartFulfillmentWork(action, shipment, voidLockedReason)
      ).map(([action, label, permission, permissionLabel]) => {
        const actionLabel =
          action === 'direct_delivery' && shipment.supplierId
            ? '송장 넣기·창고로 되돌리기'
            : label;
        const missingPermissions = [
          !access.permissions.has(permission) ? permissionLabel : null,
          action === 'consolidate' &&
          shipment.status !== 'draft' &&
          !access.permissions.has('fulfillment.shipment.reopen')
            ? '출고 재개방'
            : null,
        ].filter(Boolean);
        const canAct = missingPermissions.length === 0;

        return (
          <span
            key={action}
            className="inline-flex flex-wrap items-center gap-1"
          >
            <button
              type="button"
              aria-label={
                boxCount > 1
                  ? `상자 ${box.id.slice(0, 8)} ${actionLabel}`
                  : undefined
              }
              disabled={!canAct}
              className="text-xs text-primary underline disabled:text-gray-500 disabled:no-underline"
              onClick={(event) => onSelect(action, box.id, event.currentTarget)}
            >
              {actionLabel}
            </button>
            {!canAct && (
              <span className={mutedClass}>
                필요한 권한: {missingPermissions.join(', ')}. 출고 담당에게
                넘기세요.
              </span>
            )}
          </span>
        );
      })}
    </>
  );
}

function ShipmentLines({
  fo,
  orderId,
  orderNo,
  variant,
  query,
  onStartIntake,
  onSelectFulfillment,
  activeFulfillmentPendingKey,
  readiness,
  onReadinessChanged,
  onDialogStateChange,
}: {
  fo: { id: string };
  orderId: string;
  orderNo: string;
  variant: SectionVariant;
  query: ReturnType<typeof useFulfillmentShipments>;
  onStartIntake?: (reason: 'standard' | 'order_edit' | 'other') => void;
  onSelectFulfillment?: (
    action: FulfillmentWorkAction,
    shipmentId: string,
    opener: HTMLButtonElement,
    replacingPendingKey?: string
  ) => void;
  activeFulfillmentPendingKey?: string | null;
  readiness?: OrderActionReadinessView;
  onReadinessChanged?: () => void;
  onDialogStateChange?: (state: FulfillmentDialogState) => void;
}) {
  const look = LOOK[variant];
  const queryClient = useQueryClient();
  const [tiering, setTiering] = useState<{
    target: AllocationTierDialogTarget;
    orderId: string;
    unsettled: boolean;
    retained: boolean;
    token: number;
  } | null>(null);
  const [holdTarget, setHoldTarget] = useState<{
    shipmentId: string;
    fulfillmentOrderId: string;
    orderId: string;
    orderNo: string;
    unsettled: boolean;
    retained: boolean;
    token: number;
  } | null>(null);
  const lastOrderId = useRef(orderId);
  const dialogToken = useRef(0);

  useEffect(() => {
    if (lastOrderId.current === orderId) return;

    lastOrderId.current = orderId;
    setTiering((current) =>
      current && (current.unsettled || current.retained)
        ? { ...current, retained: true }
        : null
    );
    setHoldTarget((current) =>
      current && (current.unsettled || current.retained)
        ? { ...current, retained: true }
        : null
    );
  }, [orderId]);

  const visibleTiering =
    tiering &&
    (tiering.orderId === orderId || tiering.unsettled || tiering.retained)
      ? tiering
      : null;
  const visibleHold =
    holdTarget &&
    (holdTarget.orderId === orderId ||
      holdTarget.unsettled ||
      holdTarget.retained)
      ? holdTarget
      : null;

  useEffect(() => {
    onDialogStateChange?.({
      labels: [
        visibleHold && '보류 사유',
        visibleTiering && '할당 순위',
      ].filter((label): label is string => Boolean(label)),
      unsettled: Boolean(visibleHold?.unsettled || visibleTiering?.unsettled),
    });
  }, [onDialogStateChange, visibleHold, visibleTiering]);

  useEffect(
    () => () => onDialogStateChange?.({ labels: [], unsettled: false }),
    [onDialogStateChange]
  );
  const access = usePermissions();
  const [copyMessage, setCopyMessage] = useState<{
    shipmentId: string;
    text: string;
  } | null>(null);

  const copyBoxLink = async (shipmentId: string) => {
    try {
      await navigator.clipboard.writeText(
        new URL(
          fulfillmentDetailHref(fo.id, shipmentId),
          window.location.origin
        ).href
      );
      setCopyMessage({ shipmentId, text: '상자 상세 링크를 복사했어요.' });
    } catch {
      setCopyMessage({
        shipmentId,
        text: '링크를 복사하지 못했어요. 상자 상세 링크를 열어 주소를 복사해 주세요.',
      });
    }
  };
  const canHold =
    access.status === 'ready' &&
    useShipHold.permission.every((permission) =>
      access.permissions.has(permission)
    ) &&
    access.permissions.has('fulfillment.order.read') &&
    access.permissions.has('fulfillment.shipment.read');
  const { data, isPending, isError, refetch } = query;

  // 합친 뒤 남은 옛 상자는 쓰지 않는 상자라 보이지 않는다
  const boxes = data?.filter((s) => s.status !== 'superseded') ?? [];
  const holdVerdict = (shipmentId: string) =>
    readiness?.state === 'ready'
      ? readiness.data.shipHold.find((item) => item.shipmentId === shipmentId)
      : undefined;
  const liveForHold = (status: string) =>
    ['draft', 'planned', 'recovery_required'].includes(status);
  const holdVisible = (shipmentId: string, status: string) =>
    readiness?.state !== 'ready' ||
    (liveForHold(status) && holdVerdict(shipmentId) === undefined) ||
    (holdVerdict(shipmentId) !== undefined &&
      holdVerdict(shipmentId)?.state !== 'hidden');
  const holdReason = (shipmentId: string): string | null => {
    if (!readiness) return null;
    if (readiness.state === 'loading')
      return '작업 가능 여부를 확인하는 중이에요.';
    if (readiness.state === 'error')
      return '작업 가능 여부를 확인하지 못했어요. 다시 확인해 주세요.';

    const verdict = holdVerdict(shipmentId);
    return verdict
      ? readinessReason(verdict)
      : '작업 가능 여부를 확인하지 못했어요. 다시 확인해 주세요.';
  };
  const holdDisplayReason = (shipmentId: string, status: string) => {
    const fromReadiness = holdReason(shipmentId);
    if (fromReadiness) return fromReadiness;

    if (['shipped', 'in_transit', 'failed', 'delivered'].includes(status)) {
      return '이미 나간 상자라 보류·풀기를 할 수 없어요.';
    }

    return canHold ? null : '필요한 권한: 출고 보류. 출고 담당에게 넘기세요.';
  };

  return (
    <>
      {onSelectFulfillment && data && !isPending && !isError && (
        <CsPendingShipmentRequests
          shipments={data}
          foId={fo.id}
          activePendingKey={activeFulfillmentPendingKey}
          onSelect={onSelectFulfillment}
        />
      )}
      {isPending ? (
        <p className={look.muted}>상자를 불러오는 중…</p>
      ) : isError ? (
        <div className={`flex items-center gap-2 text-red-600 ${look.line}`}>
          <span>상자를 불러오지 못했어요.</span>
          <RetryButton variant={variant} onRetry={() => void refetch()} />
        </div>
      ) : boxes.length === 0 ? (
        <div className="space-y-2">
          <p className={look.muted}>아직 상자가 없어요.</p>
          <button type="button" disabled className="text-xs text-gray-500">
            보류하기·풀기
          </button>
          <p className={look.muted}>
            보류할 상자가 없어 지금은 멈출 수 없어요.
          </p>
        </div>
      ) : (
        <ul className="flex flex-col gap-1">
          {readiness?.state === 'error' && (
            <li>
              <button
                type="button"
                className="text-xs text-primary underline"
                onClick={readiness.retry}
              >
                작업 가능 여부 다시 확인
              </button>
            </li>
          )}
          {boxes.map((s) => (
            <li
              key={s.id}
              className={`flex flex-wrap items-center gap-2 ${look.line}`}
            >
              <Link
                href={fulfillmentDetailHref(fo.id, s.id)}
                className={look.link}
              >
                {look.boxPrefix}
                <span className="font-mono">{s.id.slice(0, 8)}</span> ·{' '}
                {shipmentStatusLabel(s.status)} — 배송·송장 보기
              </Link>
              {lookupTierMenu(s, fo.id).kind === 'menu' && (
                <>
                  <span
                    className={
                      variant === 'list'
                        ? 'tabular-nums text-[#666]'
                        : 'tabular-nums text-gray-500'
                    }
                  >
                    재고 {s.reservedQty}/{s.totalQty}
                  </span>
                  <AllocationTierBadge tier={s.allocationTier} className="" />
                  {s.stockGiven && (
                    <span className="break-keep text-gray-700">
                      {stockGivenText(s.stockGiven)}
                    </span>
                  )}
                  <Can
                    run={useChangeAllocationTier}
                    fallback={
                      onSelectFulfillment ? (
                        <span className="inline-flex flex-wrap items-center gap-1">
                          <button
                            type="button"
                            disabled
                            className="text-xs text-gray-500"
                          >
                            순위 바꾸기
                          </button>
                          <span className={look.muted}>
                            필요한 권한: 재고 배정 변경·상자 조회. 출고 담당에게
                            넘기세요.
                          </span>
                        </span>
                      ) : null
                    }
                  >
                    <AllocationTierMenu
                      current={s.allocationTier}
                      label={`주문 ${orderNo} 순위 바꾸기`}
                      onPick={(tier) =>
                        setTiering({
                          target: {
                            fulfillmentOrderId: fo.id,
                            orderText: orderNo,
                            tier,
                          },
                          orderId,
                          unsettled: false,
                          retained: false,
                          token: ++dialogToken.current,
                        })
                      }
                    />
                  </Can>
                </>
              )}
              <StockHoldStatus
                hold={s.stockHold}
                shipmentId={s.id}
                fulfillmentOrderId={
                  s.fulfillmentOrderIds?.length === 1 &&
                  s.fulfillmentOrderIds[0] === fo.id
                    ? fo.id
                    : undefined
                }
              />
              {holdVisible(s.id, s.status) && (
                <button
                  type="button"
                  disabled={
                    !canHold ||
                    (readiness &&
                      (readiness.state !== 'ready' ||
                        holdVerdict(s.id)?.state !== 'can_start')) ||
                    [
                      'shipped',
                      'in_transit',
                      'failed',
                      'delivered',
                      'superseded',
                      'canceled',
                    ].includes(s.status)
                  }
                  className="text-xs text-primary underline disabled:text-gray-500 disabled:no-underline"
                  onClick={() =>
                    setHoldTarget({
                      shipmentId: s.id,
                      fulfillmentOrderId: fo.id,
                      orderId,
                      orderNo,
                      unsettled: false,
                      retained: false,
                      token: ++dialogToken.current,
                    })
                  }
                >
                  보류하기·풀기
                </button>
              )}
              {holdVisible(s.id, s.status) &&
                holdDisplayReason(s.id, s.status) && (
                  <span className={look.muted}>
                    {holdDisplayReason(s.id, s.status)}
                  </span>
                )}
              {readiness?.state === 'ready' &&
                liveForHold(s.status) &&
                !holdVerdict(s.id) &&
                onReadinessChanged && (
                  <button
                    type="button"
                    className="text-xs text-primary underline"
                    onClick={onReadinessChanged}
                  >
                    작업 가능 여부 다시 확인
                  </button>
                )}
              {onSelectFulfillment && (
                <div className="flex flex-wrap items-center gap-2">
                  <FulfillmentWorkButtons
                    box={s}
                    boxCount={boxes.length}
                    onSelect={onSelectFulfillment}
                    mutedClass={look.muted}
                  />
                  <button
                    type="button"
                    className="text-xs text-primary underline"
                    onClick={() => void copyBoxLink(s.id)}
                  >
                    상자 상세 링크 복사
                  </button>
                  {copyMessage?.shipmentId === s.id && (
                    <span role="status">{copyMessage.text}</span>
                  )}
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      {onSelectFulfillment && !isPending && !isError && (
        <OrderShortageNotice
          key={orderId}
          orderId={orderId}
          fulfillmentOrderId={fo.id}
          boxes={boxes}
          onReloadBoxes={() => void refetch()}
        />
      )}
      <AllocationTierDialog
        target={visibleTiering?.target ?? null}
        onClose={(reason) => {
          setTiering((current) => {
            if (!current || current.token !== visibleTiering?.token)
              return current;
            return reason === 'completed' && current.retained ? current : null;
          });
        }}
        onUnsettledChange={(unsettled) =>
          setTiering((current) =>
            current &&
            current.token === visibleTiering?.token &&
            current.unsettled !== unsettled
              ? { ...current, unsettled }
              : current
          )
        }
      />
      {visibleHold && (
        <CsShipHoldDialog
          shipmentId={visibleHold.shipmentId}
          orderId={visibleHold.orderId}
          orderNo={visibleHold.orderNo}
          onClose={() => setHoldTarget(null)}
          onStartIntake={
            visibleHold.orderId === orderId ? onStartIntake : undefined
          }
          onUnsettledChange={(unsettled) =>
            setHoldTarget((current) =>
              current &&
              current.token === visibleHold.token &&
              current.unsettled !== unsettled
                ? { ...current, unsettled }
                : current
            )
          }
          onDone={async () => {
            await queryClient.invalidateQueries(
              {
                queryKey: orderQueryKeys.fulfillmentShipments(
                  visibleHold.fulfillmentOrderId
                ),
                exact: true,
              },
              { throwOnError: true }
            );
          }}
          onReadinessChanged={
            visibleHold.orderId === orderId ? onReadinessChanged : undefined
          }
        />
      )}
    </>
  );
}

type FulfillmentRef = { id: string; status: string };
type LineRouteCounts = {
  warehouse: number;
  outsourced: number;
  digital: number;
};

/** 출고주문에 들어가지 않는 상품이 어떻게 나가는지 */
function OffWarehouseNotes({
  counts,
  variant,
}: {
  counts: LineRouteCounts;
  variant: SectionVariant;
}) {
  const printGate = useReadGate(['order.order.read']);
  if (counts.outsourced === 0 && counts.digital === 0) return null;
  return (
    <ul className={`flex flex-col gap-0.5 ${LOOK[variant].muted}`}>
      {counts.outsourced > 0 && (
        <li>
          인쇄 상품은 출고주문에 들어가지 않고 인쇄소가 고객에게 바로 보내요.
          {printGate.enabled &&
            ' 진행은 아래 주문 상품의 인쇄 정보에서 볼 수 있어요.'}
        </li>
      )}
      {counts.digital > 0 && (
        <li>디지털 상품은 배송 없이 제공돼서 출고주문에 들어가지 않아요.</li>
      )}
    </ul>
  );
}

/** CS 주문조회의 «출고» — 이 주문의 출고주문·상자·처리 이력으로 바로 간다 */
export function OrderFulfillmentSection({
  orderId,
  orderNo,
  fulfillmentOrder,
  lineRouteCounts,
  variant = 'card',
  onStartIntake,
  onSelectFulfillment,
  activeFulfillmentPendingKey,
  readiness,
  onReadinessChanged,
  onDialogStateChange,
}: {
  orderId: string;
  orderNo: string;
  /** 주문 상세 응답이 싣는다. undefined 는 이 값을 싣지 않는 옛 응답이다 */
  fulfillmentOrder: FulfillmentRef | null | undefined;
  /** 주문 상세 응답이 싣는다. undefined(옛 응답)면 출고주문이 생길 상품이 있는지 모른다 */
  lineRouteCounts?: LineRouteCounts;
  variant?: SectionVariant;
  onStartIntake?: (reason: 'standard' | 'order_edit' | 'other') => void;
  onSelectFulfillment?: (
    action: FulfillmentWorkAction,
    shipmentId: string,
    opener: HTMLButtonElement,
    replacingPendingKey?: string
  ) => void;
  activeFulfillmentPendingKey?: string | null;
  readiness?: OrderActionReadinessView;
  onReadinessChanged?: () => void;
  onDialogStateChange?: (state: FulfillmentDialogState) => void;
}) {
  const gate = useReadGate(['fulfillment.order.read']);
  const [timelineOpen, setTimelineOpen] = useState(false);
  const look = LOOK[variant];

  const notes = lineRouteCounts && (
    <OffWarehouseNotes counts={lineRouteCounts} variant={variant} />
  );

  const body =
    fulfillmentOrder === undefined || gate.pending ? null : gate.failed ? (
      <p className={look.note}>
        권한을 확인하지 못해 출고주문을 보이지 않았어요. 새로고침해 주세요.
      </p>
    ) : !gate.enabled ? (
      <p className={look.note}>출고주문을 볼 권한이 없어요.</p>
    ) : fulfillmentOrder === null ? (
      <div className="flex flex-col gap-1.5">
        <p className={look.note}>
          {lineRouteCounts?.warehouse === 0
            ? '창고에서 내보낼 상품이 없는 주문이에요.'
            : '아직 출고주문이 없어요.'}
        </p>
        {notes}
      </div>
    ) : variant === 'list' ? (
      <div className="flex flex-col gap-1.5">
        <table className={CS_FORM_TABLE}>
          <tbody>
            <tr>
              <th scope="row">출고주문</th>
              <td>
                <div className="flex flex-wrap items-center gap-2">
                  <span className="rounded-[2px] border border-[#dbdbdb] bg-[#f3f3f3] px-1.5 py-0.5 text-[12px]">
                    {foStatusLabel(fulfillmentOrder.status)}
                  </span>
                  <Link
                    href={fulfillmentDetailHref(fulfillmentOrder.id)}
                    className={LIST_LINK}
                  >
                    출고주문 상세
                  </Link>
                </div>
              </td>
            </tr>
            <FulfillmentShipments
              fo={fulfillmentOrder}
              orderId={orderId}
              orderNo={orderNo}
              variant="list"
              onStartIntake={onStartIntake}
              onSelectFulfillment={onSelectFulfillment}
              activeFulfillmentPendingKey={activeFulfillmentPendingKey}
              readiness={readiness}
              onReadinessChanged={onReadinessChanged}
              onDialogStateChange={onDialogStateChange}
            />
          </tbody>
        </table>
        {notes}
      </div>
    ) : (
      <div className="flex flex-col gap-1.5">
        <div className="flex flex-wrap items-center gap-2">
          <FoStatusBadge status={fulfillmentOrder.status} />
          <Link
            href={fulfillmentDetailHref(fulfillmentOrder.id)}
            className="rounded text-sm text-primary underline focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2"
          >
            출고주문 상세
          </Link>
        </div>
        <FulfillmentShipments
          fo={fulfillmentOrder}
          orderId={orderId}
          orderNo={orderNo}
          variant="card"
          onStartIntake={onStartIntake}
          onSelectFulfillment={onSelectFulfillment}
          activeFulfillmentPendingKey={activeFulfillmentPendingKey}
          readiness={readiness}
          onReadinessChanged={onReadinessChanged}
          onDialogStateChange={onDialogStateChange}
        />
        {notes}
      </div>
    );

  const timeline = timelineOpen && (
    <BusinessTimelineModal
      order={{ orderId, orderNo }}
      open={timelineOpen}
      onOpenChange={setTimelineOpen}
    />
  );

  if (variant === 'list') {
    return (
      <section
        id="cs-fulfillment-section"
        aria-label="출고"
        className="flex scroll-mt-20 flex-col gap-1.5 text-[13px] text-[#333]"
      >
        <div className="flex items-center justify-between gap-2">
          <h3 className={CS_TITLE}>출고</h3>
          <button
            type="button"
            className={LIST_SMALL}
            onClick={() => setTimelineOpen(true)}
          >
            주문 이력 보기
          </button>
        </div>
        {body}
        {timeline}
      </section>
    );
  }

  return (
    <section
      id="cs-fulfillment-section"
      className="scroll-mt-20 rounded-md border border-gray-200 bg-white p-4"
    >
      <div className="mb-3 flex items-center justify-between gap-2">
        <h3 className="text-sm font-semibold text-gray-700">출고</h3>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => setTimelineOpen(true)}
        >
          주문 이력 보기
        </Button>
      </div>
      {body}
      {timeline}
    </section>
  );
}
