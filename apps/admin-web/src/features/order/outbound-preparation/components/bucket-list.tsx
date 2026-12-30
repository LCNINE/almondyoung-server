'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { Can } from '@/components/auth/can';
import { replenishmentSkuHref } from '@/features/inventory/replenishment/suggestion-model';
import { useCanOpen } from '@/hooks/use-permission';
import { Button } from '@/components/ui/button';
import { DirectDeliveryButton } from '@/features/order/one-order-direct/direct-delivery-button';
import { stockGivenText } from '@/features/order/allocation-tier/allocation-tier-copy';
import {
  AllocationTierDialog,
  type AllocationTierDialogTarget,
} from '@/features/order/allocation-tier/allocation-tier-dialog';
import { AllocationTierMenu } from '@/features/order/allocation-tier/allocation-tier-menu';
import { preparationTierMenu } from '@/features/order/allocation-tier/tier-menu-placement';
import {
  useChangeAllocationTier,
  useCreateShipmentConsolidation,
  useRunOutboundPreparation,
  useSplitShipment,
} from '@/lib/services/orders';
import type {
  PreparationBucketDto,
  PreparationMergeGroup,
} from '@/lib/types/dto/fulfillment';
import {
  batchReturnNextStep,
  batchReturnText,
  bulkSelectableShipments,
  PREPARATION_BATCH_LIMIT,
  plannedOrderText,
  recallNextStep,
  recallReturnText,
  SELECTABLE_BUCKETS,
  type ShipmentGroup,
  mergeBlockedText,
  mergeGroupedShipments,
  shipmentGroupOf,
  shipmentMergeBlockText,
  shortPickText,
  showsShipmentDetailLink,
  splitOptionName,
} from '../preparation-model';
import { kstToday } from '@/features/order/matching/lib/date-key';
import { incomingCopy } from '../blocked-copy';
import { BUCKET_LABELS } from './bucket-table';
import { StockHoldStatus } from '@/features/order/stock-hold/stock-hold-status';
import { BoxTable } from './box-table';
import { NeedsInfoList } from './needs-info-list';
import { OrderHistoryLink } from './order-history-link';
import { ProfileSplitDialog } from './profile-split-dialog';

export function BucketList({
  bucket,
  warehouseId,
  selectedIds,
  busy,
  onToggle,
  onToggleAll,
  onMerge,
  canPrepare,
  onPrepareSeparately,
  historyHref,
}: {
  bucket: PreparationBucketDto;
  warehouseId: string;
  selectedIds: string[];
  busy: boolean;
  onToggle: (id: string, checked: boolean) => void;
  onToggleAll: (checked: boolean) => void;
  onMerge: (id: string) => void;
  canPrepare: boolean;
  onPrepareSeparately: () => void;
  // 이 줄의 상자에 든 주문만 보이는 주문내역 주소
  historyHref?: string;
}) {
  const [splitting, setSplitting] = useState<{
    shipmentId: string;
    orderText: string;
  } | null>(null);
  const [tiering, setTiering] = useState<AllocationTierDialogTarget | null>(
    null
  );
  const selected = new Set(selectedIds);
  const choosable = SELECTABLE_BUCKETS.has(bucket.bucket);
  const now = useNow();
  const today = kstToday(now);
  const shortPicks = bucket.shipments.filter((shipment) => shipment.shortPick);
  // 하나씩 고른 결품 상자만큼 전체 선택이 담을 수 있는 상자가 줄어든다
  const keptCount = shortPicks.filter((shipment) =>
    selected.has(shipment.shipmentId)
  ).length;
  const selectable = bulkSelectableShipments(bucket.shipments).slice(
    0,
    PREPARATION_BATCH_LIMIT - keptCount
  );
  const others = bucket.shipments.length - shortPicks.length;
  const returnedCount =
    bucket.batchReturnCount ??
    bucket.shipments.filter(
      (shipment) => shipmentGroupOf(shipment) === 'batch_return'
    ).length;
  const recalledCount =
    bucket.recallReturnCount ??
    bucket.shipments.filter(
      (shipment) => shipmentGroupOf(shipment) === 'recall_return'
    ).length;
  // 앞 쪽에서 돌아온 상자가 끝나도, 묶음이 있는 분류면 첫 줄에 묶음 이름을 단다
  const shipments =
    bucket.bucket === 'mergeable'
      ? mergeGroupedShipments(bucket.shipments)
      : bucket.shipments;
  const mergeKeys = [
    ...new Set(shipments.flatMap((shipment) => shipment.mergeGroup?.key ?? [])),
  ];
  const hasReturns =
    (bucket.shortPickCount ?? shortPicks.length) +
      returnedCount +
      recalledCount >
    0;
  const groupTitle: Record<ShipmentGroup, string> = {
    short_pick: `결품으로 돌아온 상자 ${
      bucket.shortPickCount ?? shortPicks.length
    }건 — 자리 수량을 확인한 뒤 하나씩 골라 주세요`,
    batch_return: `배치에서 빠져 돌아온 상자 ${returnedCount}건 — 뺀 이유를 보고 다시 준비해 주세요`,
    recall_return: `출고를 되돌린 상자 ${recalledCount}건 — 되돌린 이유를 보고 다시 준비해 주세요`,
    other: '그 밖의 상자',
  };
  const selectAllLabel = `${shortPicks.length > 0 ? '결품 상자 빼고 ' : ''}${
    others > PREPARATION_BATCH_LIMIT - keptCount
      ? `앞 ${PREPARATION_BATCH_LIMIT - keptCount}건 선택`
      : '전체 선택'
  }`;
  const allChecked =
    selectable.length > 0 &&
    selectable.every((shipment) => selected.has(shipment.shipmentId))
      ? true
      : selectedIds.length > 0
        ? 'indeterminate'
        : false;

  return (
    <section
      className="space-y-3"
      aria-label={`${BUCKET_LABELS[bucket.bucket]} 내역`}
    >
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="text-sm font-semibold">
          {BUCKET_LABELS[bucket.bucket]} 내역
          {mergeKeys.length > 0 &&
            ` · ${shipments.length}장 → ${mergeKeys.length}묶음`}
          {choosable && ` · ${selectedIds.length}건 선택`}
        </h2>
        {historyHref && <OrderHistoryLink href={historyHref} />}
        {bucket.bucket === 'unavailable' && (
          <Button size="sm" variant="outline" className="ml-auto" asChild>
            <Link href="/inventory/inbound">입고 화면</Link>
          </Button>
        )}
      </div>
      {bucket.bucket === 'unavailable' && (
        <p className="text-sm text-muted-foreground">
          재고가 들어오면 순위가 높은 주문부터, 같은 순위면 먼저 주문한 순서로
          자동으로 확보돼요.{' '}
          <Can
            run={useChangeAllocationTier}
            fallback="먼저 보내야 하는 주문은 순위를 바꿀 수 있는 담당자에게 알려 주세요."
          >
            먼저 보내야 하는 주문은 «순위 바꾸기»에서 «우선»으로 바꾸세요.
          </Can>
        </p>
      )}
      {bucket.bucket === 'mergeable' && (
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" asChild>
            <Link
              href={`/order/consolidation?warehouseId=${encodeURIComponent(warehouseId)}`}
            >
              합치러 가기
            </Link>
          </Button>
          <Can run={useRunOutboundPreparation}>
            <Button
              size="sm"
              variant="outline"
              disabled={busy || !canPrepare || selectedIds.length === 0}
              onClick={onPrepareSeparately}
            >
              고른 {selectedIds.length}건 따로 보내기
            </Button>
          </Can>
        </div>
      )}
      {bucket.count > PREPARATION_BATCH_LIMIT && (
        <p className="text-sm font-semibold text-foreground">
          한 번에 100건까지 처리해요
        </p>
      )}
      <BoxTable
        rows={shipments.map((shipment) => ({
          bucket: bucket.bucket,
          shipment,
        }))}
        now={now}
        selection={
          choosable
            ? {
                selected,
                busy,
                allChecked,
                allLabel: selectAllLabel,
                allDisabled: selectable.length === 0,
                onToggle,
                onToggleAll,
              }
            : undefined
        }
        groupTitleAt={(index) => {
          const group = shipments[index].mergeGroup;

          if (group) {
            return group.key !== shipments[index - 1]?.mergeGroup?.key ? (
              <MergeHead
                no={mergeKeys.indexOf(group.key) + 1}
                group={group}
                busy={busy}
                onMerge={() =>
                  onMerge(
                    (
                      shipments.find(
                        (entry) =>
                          entry.mergeGroup?.key === group.key &&
                          !shipmentMergeBlockText(entry, group)
                      ) ?? shipments[index]
                    ).shipmentId
                  )
                }
              />
            ) : null;
          }

          return (
            index === 0
              ? hasReturns
              : shipmentGroupOf(shipments[index]) !==
                shipmentGroupOf(shipments[index - 1])
          )
            ? groupTitle[shipmentGroupOf(shipments[index])]
            : null;
        }}
        status={({ shipment }) => {
          const blocked =
            shipment.mergeGroup &&
            shipmentMergeBlockText(shipment, shipment.mergeGroup);

          return (
            <>
              {blocked && (
                <span className="block font-semibold text-foreground">
                  {blocked}
                </span>
              )}
              <ReasonCell
                bucket={bucket.bucket}
                shipment={shipment}
                today={today}
              />
            </>
          );
        }}
        actions={({ shipment }) => (
          <>
            {bucket.bucket === 'mergeable' && !shipment.mergeGroup && (
              <Can run={useCreateShipmentConsolidation}>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy}
                  onClick={() => onMerge(shipment.shipmentId)}
                >
                  합치기
                </Button>
              </Can>
            )}
            {bucket.bucket === 'needs_info' && shipment.profileSplit && (
              <Can run={useSplitShipment}>
                <Button
                  size="sm"
                  disabled={busy}
                  onClick={() =>
                    setSplitting({
                      shipmentId: shipment.shipmentId,
                      orderText: plannedOrderText(shipment),
                    })
                  }
                >
                  배송 프로필별로 나누기
                </Button>
              </Can>
            )}
            {bucket.bucket === 'held' ? (
              <StockHoldStatus
                hold={shipment.stockHold}
                shipmentId={shipment.shipmentId}
                fulfillmentOrderId={
                  shipment.fulfillmentOrderIds.length === 1
                    ? shipment.fulfillmentOrderIds[0]
                    : undefined
                }
              />
            ) : (
              <TierMenuCell
                bucket={bucket.bucket}
                shipment={shipment}
                disabled={busy}
                onPick={setTiering}
              />
            )}
            {(bucket.bucket === 'unavailable' ||
              bucket.bucket === 'partial') && (
              <DirectDeliveryButton
                shipmentId={shipment.shipmentId}
                orderText={plannedOrderText(shipment)}
                disabled={busy}
              />
            )}
            {showsShipmentDetailLink(bucket.bucket, shipment) && (
              <Button size="sm" variant="outline" asChild>
                <Link
                  href={`/order/fulfillments?shipmentId=${encodeURIComponent(shipment.shipmentId)}`}
                >
                  상자 상세
                </Link>
              </Button>
            )}
          </>
        )}
      />
      {splitting && (
        <ProfileSplitDialog
          key={splitting.shipmentId}
          shipmentId={splitting.shipmentId}
          orderText={splitting.orderText}
          split={
            shipments.find(
              (shipment) => shipment.shipmentId === splitting.shipmentId
            )?.profileSplit ?? null
          }
          onClose={() => setSplitting(null)}
        />
      )}
      <AllocationTierDialog target={tiering} onClose={() => setTiering(null)} />
    </section>
  );
}

// 합칠 주문 있음: 묶음 머리 줄. 합치기는 묶음 단위로 한 번 누른다
function MergeHead({
  no,
  group,
  busy,
  onMerge,
}: {
  no: number;
  group: PreparationMergeGroup;
  busy: boolean;
  onMerge: () => void;
}) {
  const blocked = mergeBlockedText(group);
  const who = [group.recipientName, group.phone, group.roadAddress]
    .filter(Boolean)
    .join(' · ');

  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
      <span>묶음 {no}</span>
      {who && <span className="font-normal">받는 분 {who}</span>}
      <span className="text-xs font-normal text-muted-foreground">
        상자 {group.shipmentCount}개를 1개로
      </span>
      {group.memoDiffers && (
        <span className="rounded-sm border bg-background px-1.5 py-0.5 text-xs">
          배송 메모가 달라요
        </span>
      )}
      <span className="ml-auto flex items-center gap-2">
        {blocked && (
          <span className="text-xs font-normal text-muted-foreground">
            {blocked}
          </span>
        )}
        <Can run={useCreateShipmentConsolidation}>
          <Button size="sm" disabled={busy} onClick={onMerge}>
            이 묶음 합치기
          </Button>
        </Can>
      </span>
    </div>
  );
}

// 순위는 주문(출고주문) 단위다 — 합포장 상자는 어느 주문을 바꿀지 이 줄로 정할 수 없다
function TierMenuCell({
  bucket,
  shipment,
  disabled,
  onPick,
}: {
  bucket: PreparationBucketDto['bucket'];
  shipment: PreparationBucketDto['shipments'][number];
  disabled: boolean;
  onPick: (target: AllocationTierDialogTarget) => void;
}) {
  const placement = preparationTierMenu(bucket, shipment);

  if (placement.kind === 'none') return null;

  return (
    <Can run={useChangeAllocationTier}>
      {placement.kind === 'per_order' ? (
        <span className="self-center text-xs text-muted-foreground">
          주문마다 따로 바꿉니다 — 정체 보드의 예약 단계나 주문 조회에서
        </span>
      ) : (
        <AllocationTierMenu
          current={shipment.allocationTier}
          disabled={disabled}
          label={
            shipment.orderNos.length > 0
              ? `주문 ${shipment.orderNos.join(', ')} 순위 바꾸기`
              : undefined
          }
          onPick={(tier) =>
            onPick({
              fulfillmentOrderId: placement.fulfillmentOrderId,
              orderText: shipment.orderNos.join(', ') || null,
              tier,
            })
          }
        />
      )}
    </Can>
  );
}

function ReasonCell({
  bucket,
  shipment,
  today,
}: {
  bucket: PreparationBucketDto['bucket'];
  shipment: PreparationBucketDto['shipments'][number];
  today: string;
}) {
  const nextStep =
    batchReturnNextStep(bucket, shipment) ?? recallNextStep(bucket, shipment);
  const replenishment = useCanOpen('/inventory/replenishment');
  const canOpenReplenishment =
    replenishment.status === 'ready' && replenishment.allowed;
  const blocked = blockedReason(bucket, shipment, canOpenReplenishment, today);
  const splitReason = (shipment.split?.reason || shipment.stockGiven) && (
    <>
      {shipment.stockGiven && (
        <span className="block break-keep text-xs text-foreground">
          {stockGivenText(shipment.stockGiven)}
        </span>
      )}
      {shipment.split?.reason && (
        <span className="block text-xs">
          나눈 이유 · {shipment.split.reason}
        </span>
      )}
    </>
  );

  const recall = shipment.recallReturn ?? null;

  if (!shipment.shortPick?.length && !shipment.batchReturn && !recall) {
    if (!splitReason) {
      return blocked ?? <ReasonText shipment={shipment} />;
    }

    return (
      <>
        {blocked ??
          (shipment.reason && (
            <span className="block">
              <ReasonText shipment={shipment} />
            </span>
          ))}
        {splitReason}
      </>
    );
  }

  return (
    <>
      {shipment.shortPick?.length ? (
        <span className="block font-medium text-foreground">
          {shortPickText(shipment.shortPick)}
        </span>
      ) : (
        shipment.batchReturn && (
          <span className="block font-medium text-foreground">
            {shipment.batchReturn.reason}
          </span>
        )
      )}
      {shipment.batchReturn && (
        <span className="block text-xs">
          {batchReturnText(shipment.batchReturn)}
        </span>
      )}
      {recall && (
        <>
          <span className="block font-medium text-foreground">
            {recall.reason ? `출고 되돌림 — ${recall.reason}` : '출고 되돌림'}
          </span>
          <span className="block text-xs">{recallReturnText(recall)}</span>
        </>
      )}
      {blocked ??
        (shipment.reason && (
          <span className="block">
            <ReasonText shipment={shipment} />
          </span>
        ))}
      {nextStep && <span className="block text-foreground">{nextStep}</span>}
      {splitReason}
    </>
  );
}

// 출고불가·부분출고는 모자란 상품이 언제·어디서 오는지, 정보 부족은 고칠 것과 고치는 곳
function blockedReason(
  bucket: PreparationBucketDto['bucket'],
  shipment: PreparationBucketDto['shipments'][number],
  canOpenReplenishment: boolean,
  today: string
) {
  if (bucket === 'needs_info' && shipment.needsInfo?.length) {
    return <NeedsInfoList issues={shipment.needsInfo} />;
  }

  const lines = (shipment.lines ?? []).filter((line) => line.stock);

  if (
    (bucket !== 'unavailable' && bucket !== 'partial') ||
    lines.length === 0
  ) {
    return null;
  }

  // 사유가 같은 상품은 한 덩어리로 묶는다
  const groups = new Map<
    string,
    { state: string; action: string | null; lines: typeof lines }
  >();

  for (const line of lines) {
    if (!line.stock) continue;

    const { state, action } = incomingCopy(
      line.stock,
      today,
      shipment.allocationTier === 'hold'
    );
    const key = `${state}\n${action ?? ''}`;
    const group = groups.get(key) ?? { state, action, lines: [] };

    group.lines.push(line);
    groups.set(key, group);
  }

  // 상품 칸에 줄마다 이름이 있으니, 상태가 상품마다 갈릴 때만 어느 상품의 상태인지 붙인다
  const named = groups.size > 1;

  return (
    <ul role="list" className="space-y-2">
      {[...groups.values()].map((group, index) => (
        <li key={index} className="break-keep">
          {named && (
            <span className="block text-xs font-semibold text-foreground/70">
              {group.lines.map(shortLineName).join(' · ')}
            </span>
          )}
          <span className="block font-semibold text-foreground">
            {group.state}
          </span>
          {group.action && (
            <span className="block text-xs">{group.action}</span>
          )}
          {canOpenReplenishment &&
            group.lines.map(
              (line) =>
                line.stock?.skuId &&
                (line.stock.elsewhere?.onHand ?? 0) > 0 && (
                  <Link
                    key={line.stock.skuId}
                    href={replenishmentSkuHref(line.stock.skuId)}
                    className="block w-fit whitespace-nowrap text-xs text-primary underline underline-offset-2"
                  >
                    보충 제안에서 보기
                  </Link>
                )
            )}
        </li>
      ))}
    </ul>
  );
}

// 사유 칸에선 상품 칸에 이미 있는 상품명 대신 옵션만 짧게. 옵션이 없으면 이름 그대로
function shortLineName(line: { name: string }): string {
  const { option } = splitOptionName(line.name);

  return option ? option.slice(1, -1) : line.name;
}

// 경과 시간이 화면을 열어 둔 동안에도 흐르게 한다
export function useNow() {
  const [now, setNow] = useState(() => new Date());

  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 60_000);

    return () => clearInterval(id);
  }, []);

  return now;
}

function ReasonText({
  shipment,
}: {
  shipment: { reason: string | null; carrierCode?: string | null };
}) {
  if (!shipment.reason) return <>-</>;

  return (
    <span
      title={
        shipment.carrierCode
          ? `운송사 코드: ${shipment.carrierCode}`
          : undefined
      }
    >
      {shipment.reason}
    </span>
  );
}
