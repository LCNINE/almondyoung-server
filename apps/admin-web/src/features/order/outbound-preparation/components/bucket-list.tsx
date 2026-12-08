'use client';

import Link from 'next/link';
import { Fragment, useEffect, useState } from 'react';
import { Can } from '@/components/auth/can';
import { replenishmentSkuHref } from '@/features/inventory/replenishment/suggestion-model';
import { useCanOpen } from '@/hooks/use-permission';
import { splitShareText } from '@/features/order/fulfillments/detail/consolidation-sheet-model';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { DirectDeliveryButton } from '@/features/order/one-order-direct/direct-delivery-button';
import { AllocationTierBadge } from '@/features/order/allocation-tier/allocation-tier-badge';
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
  PreparationLineDto,
} from '@/lib/types/dto/fulfillment';
import {
  APART_REASON_LABELS,
  batchReturnNextStep,
  batchReturnText,
  bulkSelectableShipments,
  isShortLine,
  orderAgeOf,
  PREPARATION_BATCH_LIMIT,
  plannedOrderText,
  recallNextStep,
  recallReturnText,
  SELECTABLE_BUCKETS,
  type ShipmentGroup,
  shipmentGroupOf,
  shortPickText,
  showsShipmentDetailLink,
  splitOptionName,
  splitQuantities,
} from '../preparation-model';
import { kstToday } from '@/features/order/matching/lib/date-key';
import { freeStock, incomingCopy } from '../blocked-copy';
import { BUCKET_LABELS } from './bucket-table';
import { StockHoldStatus } from '@/features/order/stock-hold/stock-hold-status';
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
  historyHref: string;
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
  const showsRecipient = bucket.bucket === 'ready';
  const columns = 6 + (choosable ? 1 : 0) + (showsRecipient ? 1 : 0);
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
          {choosable && ` · ${selectedIds.length}건 선택`}
        </h2>
        <OrderHistoryLink href={historyHref} />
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
      {bucket.bucket === 'partial' || bucket.bucket === 'unavailable' ? (
        <ShortageTable
          bucket={bucket.bucket}
          shipments={bucket.shipments}
          choosable={choosable}
          selected={selected}
          busy={busy}
          now={now}
          today={today}
          hasReturns={hasReturns}
          groupTitle={groupTitle}
          allChecked={allChecked}
          selectAllLabel={selectAllLabel}
          selectableCount={selectable.length}
          onToggle={onToggle}
          onToggleAll={onToggleAll}
          onTier={setTiering}
        />
      ) : (
        <div className="rounded-md border">
          <Table>
            <TableHeader>
              <TableRow>
                {choosable && (
                  <TableHead className="w-10">
                    <Checkbox
                      aria-label={selectAllLabel}
                      checked={allChecked}
                      disabled={busy || selectable.length === 0}
                      onCheckedChange={(checked) =>
                        onToggleAll(checked === true)
                      }
                    />
                  </TableHead>
                )}
                <TableHead>주문번호</TableHead>
                <TableHead>주문일</TableHead>
                {showsRecipient && <TableHead>받는 분</TableHead>}
                <TableHead>상품</TableHead>
                <TableHead>수량</TableHead>
                <TableHead>사유</TableHead>
                <TableHead>기능</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {bucket.shipments.map((shipment, index) => (
                <Fragment key={shipment.shipmentId}>
                  {(index === 0
                    ? hasReturns
                    : shipmentGroupOf(shipment) !==
                      shipmentGroupOf(bucket.shipments[index - 1])) && (
                    <TableRow className="bg-muted/50 hover:bg-muted/50">
                      <TableCell
                        colSpan={columns}
                        className="text-sm font-semibold"
                      >
                        {groupTitle[shipmentGroupOf(shipment)]}
                      </TableCell>
                    </TableRow>
                  )}
                  <TableRow>
                    {choosable && (
                      <TableCell>
                        <Checkbox
                          aria-label={`${plannedOrderText(shipment)} 선택`}
                          checked={selected.has(shipment.shipmentId)}
                          disabled={busy}
                          onCheckedChange={(checked) =>
                            onToggle(shipment.shipmentId, checked === true)
                          }
                        />
                      </TableCell>
                    )}
                    <TableCell className="tabular-nums">
                      {plannedOrderText(shipment)}
                      <AllocationTierBadge tier={shipment.allocationTier} />
                      {shipment.owner && (
                        <span className="mt-1 block w-fit rounded bg-muted px-1.5 py-0.5 text-xs font-semibold text-foreground">
                          3PL · {shipment.owner.name}
                        </span>
                      )}
                      {shipment.apartReasons?.length ? (
                        <span className="mt-1 block w-fit rounded bg-muted px-1.5 py-0.5 text-xs font-semibold text-foreground">
                          {shipment.apartReasons
                            .map((reason) => APART_REASON_LABELS[reason])
                            .join(' · ')}
                        </span>
                      ) : null}
                      {shipment.split && (
                        <span className="block text-xs font-medium text-foreground">
                          {splitShareText(shipment.split)}
                        </span>
                      )}
                    </TableCell>
                    <TableCell className="whitespace-nowrap tabular-nums">
                      <OrderAgeCell orderedAt={shipment.orderedAt} now={now} />
                    </TableCell>
                    {showsRecipient && (
                      <TableCell className="whitespace-nowrap">
                        {shipment.recipient?.name ?? '-'}
                      </TableCell>
                    )}
                    <TableCell>{shipment.itemSummary}</TableCell>
                    <TableCell className="tabular-nums">
                      {shipment.totalQty}
                    </TableCell>
                    <TableCell className="min-w-72 whitespace-normal text-sm text-muted-foreground">
                      <ReasonCell
                        bucket={bucket.bucket}
                        shipment={shipment}
                        today={today}
                      />
                    </TableCell>
                    <TableCell>
                      <div className="flex flex-wrap gap-1">
                        {bucket.bucket === 'mergeable' && (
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
                        {bucket.bucket === 'needs_info' &&
                          shipment.profileSplit && (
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
                        {bucket.bucket !== 'held' && (
                          <TierMenuCell
                            bucket={bucket.bucket}
                            shipment={shipment}
                            disabled={busy}
                            onPick={setTiering}
                          />
                        )}
                        {bucket.bucket === 'held' && (
                          <StockHoldStatus
                            hold={shipment.stockHold}
                            shipmentId={shipment.shipmentId}
                            fulfillmentOrderId={
                              shipment.fulfillmentOrderIds.length === 1
                                ? shipment.fulfillmentOrderIds[0]
                                : undefined
                            }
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
                      </div>
                    </TableCell>
                  </TableRow>
                </Fragment>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
      {splitting && (
        <ProfileSplitDialog
          key={splitting.shipmentId}
          shipmentId={splitting.shipmentId}
          orderText={splitting.orderText}
          split={
            bucket.shipments.find(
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

// 상품 대표 이미지는 공개 파일이라 프록시 없이 file-service 공개 주소로 바로 받는다(재고 현황과 같은 방식)
const PUBLIC_FILE_BASE = (
  process.env.NEXT_PUBLIC_FILE_PUBLIC_URL ?? 'https://file.almondyoung.com'
).replace(/\/$/, '');

type Shipment = PreparationBucketDto['shipments'][number];
type Line = PreparationLineDto;

// 부분출고·출고불가: 상자 한 칸에 상품 한 줄씩. 주문정보·상태·기능은 상자 단위로 합친다
function ShortageTable({
  bucket,
  shipments,
  choosable,
  selected,
  busy,
  now,
  today,
  hasReturns,
  groupTitle,
  allChecked,
  selectAllLabel,
  selectableCount,
  onToggle,
  onToggleAll,
  onTier,
}: {
  bucket: 'partial' | 'unavailable';
  shipments: Shipment[];
  choosable: boolean;
  selected: Set<string>;
  busy: boolean;
  now: Date;
  today: string;
  hasReturns: boolean;
  groupTitle: Record<ShipmentGroup, string>;
  allChecked: boolean | 'indeterminate';
  selectAllLabel: string;
  selectableCount: number;
  onToggle: (id: string, checked: boolean) => void;
  onToggleAll: (checked: boolean) => void;
  onTier: (target: AllocationTierDialogTarget) => void;
}) {
  const [opened, setOpened] = useState<Set<string>>(() => new Set());
  const columns = 7 + (choosable ? 1 : 0);

  const toggleFull = (id: string) =>
    setOpened((current) => {
      const next = new Set(current);

      if (next.has(id)) next.delete(id);
      else next.add(id);

      return next;
    });

  return (
    <div className="overflow-x-auto">
      <table className="w-full border-collapse text-sm [&_td]:border [&_td]:px-3 [&_td]:py-2.5">
        <thead>
          <tr className="bg-muted/40 text-left text-[13px] text-foreground/80 [&>th]:border [&>th]:px-3 [&>th]:py-2.5 [&>th]:font-semibold [&>th]:whitespace-nowrap">
            {choosable && (
              <th className="w-10">
                <Checkbox
                  aria-label={selectAllLabel}
                  checked={allChecked}
                  disabled={busy || selectableCount === 0}
                  onCheckedChange={(checked) => onToggleAll(checked === true)}
                />
              </th>
            )}
            <th className="w-52">주문정보</th>
            <th>상품</th>
            <th className="w-16 text-right">주문</th>
            <th className="w-32 text-right">쓸 수 있는 재고</th>
            <th className="w-24">부족</th>
            <th className="w-56">상태</th>
            <th className="w-32 text-center">기능</th>
          </tr>
        </thead>
        <tbody>
          {shipments.map((shipment, index) => {
            const lines = shipment.lines ?? [];
            const short = lines.filter(isShortLine);
            const full = lines.filter((line) => !isShortLine(line));
            // 부분출고는 모자란 상품만 펼쳐 두고 다 있는 상품은 눌러서 본다
            const foldsFull = bucket === 'partial' && short.length > 0;
            const open = opened.has(shipment.shipmentId);
            const shown: (Line | null)[] = foldsFull
              ? [...short, ...(open ? full : [])]
              : lines.length > 0
                ? lines
                : [null];
            const span = shown.length + (foldsFull && full.length > 0 ? 1 : 0);

            return (
              <Fragment key={shipment.shipmentId}>
                {(index === 0
                  ? hasReturns
                  : shipmentGroupOf(shipment) !==
                    shipmentGroupOf(shipments[index - 1])) && (
                  <tr className="bg-muted/50">
                    <td colSpan={columns} className="font-semibold">
                      {groupTitle[shipmentGroupOf(shipment)]}
                    </td>
                  </tr>
                )}
                {shown.map((line, lineIndex) => (
                  <tr key={lineIndex}>
                    {lineIndex === 0 && (
                      <>
                        {choosable && (
                          <td rowSpan={span} className="align-top">
                            <Checkbox
                              aria-label={`${plannedOrderText(shipment)} 선택`}
                              checked={selected.has(shipment.shipmentId)}
                              disabled={busy}
                              onCheckedChange={(checked) =>
                                onToggle(shipment.shipmentId, checked === true)
                              }
                            />
                          </td>
                        )}
                        <td rowSpan={span} className="align-top">
                          <OrderInfo
                            bucket={bucket}
                            shipment={shipment}
                            now={now}
                          />
                        </td>
                      </>
                    )}
                    <LineCells line={line} fallback={shipment.itemSummary} />
                    {lineIndex === 0 && (
                      <>
                        <td
                          rowSpan={span}
                          className="whitespace-normal text-[13px] text-muted-foreground"
                        >
                          <ReasonCell
                            bucket={bucket}
                            shipment={shipment}
                            today={today}
                          />
                        </td>
                        <td rowSpan={span} className="text-center">
                          <div className="inline-flex flex-col items-stretch gap-1.5">
                            <TierMenuCell
                              bucket={bucket}
                              shipment={shipment}
                              disabled={busy}
                              onPick={onTier}
                            />
                            <DirectDeliveryButton
                              shipmentId={shipment.shipmentId}
                              orderText={plannedOrderText(shipment)}
                              disabled={busy}
                            />
                            {showsShipmentDetailLink(bucket, shipment) && (
                              <Button size="sm" variant="outline" asChild>
                                <Link
                                  href={`/order/fulfillments?shipmentId=${encodeURIComponent(shipment.shipmentId)}`}
                                >
                                  상자 상세
                                </Link>
                              </Button>
                            )}
                          </div>
                        </td>
                      </>
                    )}
                  </tr>
                ))}
                {foldsFull && full.length > 0 && (
                  <tr>
                    <td colSpan={4} className="py-1.5">
                      <button
                        type="button"
                        className="text-[13px] text-muted-foreground hover:text-foreground"
                        aria-expanded={open}
                        onClick={() => toggleFull(shipment.shipmentId)}
                      >
                        {open
                          ? '다 있는 상품 접기 ▴'
                          : `다 있는 상품 ${full.length}종 보기 ▾`}
                      </button>
                    </td>
                  </tr>
                )}
              </Fragment>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function OrderInfo({
  bucket,
  shipment,
  now,
}: {
  bucket: 'partial' | 'unavailable';
  shipment: Shipment;
  now: Date;
}) {
  const age = orderAgeOf(shipment.orderedAt, now);
  const lines = shipment.lines ?? [];

  return (
    <div className="flex flex-col gap-0.5 text-xs text-muted-foreground">
      <span className="break-all text-sm font-bold tabular-nums text-foreground">
        {plannedOrderText(shipment)}
      </span>
      {age && (
        <span className="tabular-nums">
          {age.dateText} ·{' '}
          <span className={age.long ? 'font-semibold text-foreground' : ''}>
            {age.waitText}
          </span>
        </span>
      )}
      {shipment.allocationTier === 'hold' ? (
        <span className="mt-1 w-fit rounded-sm bg-[#595f69] px-1.5 py-0.5 font-bold text-white">
          할당제외
        </span>
      ) : (
        <AllocationTierBadge tier={shipment.allocationTier} />
      )}
      {shipment.owner && (
        <span className="mt-1 w-fit rounded bg-muted px-1.5 py-0.5 font-semibold text-foreground">
          3PL · {shipment.owner.name}
        </span>
      )}
      {shipment.apartReasons?.length ? (
        <span className="mt-1 w-fit rounded bg-muted px-1.5 py-0.5 font-semibold text-foreground">
          {shipment.apartReasons
            .map((reason) => APART_REASON_LABELS[reason])
            .join(' · ')}
        </span>
      ) : null}
      {shipment.split && <span>{splitShareText(shipment.split)}</span>}
      {bucket === 'partial' && lines.length > 0 && (
        <span className="tabular-nums">
          지금 보낼 수{' '}
          <b className="text-foreground">{splitQuantities(lines).now}</b> / 전체{' '}
          {shipment.totalQty}개
        </span>
      )}
    </div>
  );
}

function Qty({ value }: { value: number }) {
  return (
    <>
      <b className="font-bold text-foreground">{value}</b>
      <span className="ml-0.5 text-xs text-muted-foreground">개</span>
    </>
  );
}

const Dash = () => <span className="text-muted-foreground/40">–</span>;

// 상품·주문·쓸 수 있는 재고·부족 네 칸. 줄이 없는 옛 응답은 상품 요약만
function LineCells({
  line,
  fallback,
}: {
  line: Line | null;
  fallback: string;
}) {
  if (!line) {
    return (
      <>
        <td>{fallback}</td>
        <td className="text-right">
          <Dash />
        </td>
        <td className="text-right">
          <Dash />
        </td>
        <td>
          <Dash />
        </td>
      </>
    );
  }

  const short = Math.max(0, line.qty - line.reservedQty);
  const others = line.stock
    ? Math.min(Math.max(0, line.stock.onHand), line.stock.reservedByOthers)
    : 0;

  return (
    <>
      <td>
        <div className="flex items-center gap-2.5">
          {line.imageFileId ? (
            <img
              src={`${PUBLIC_FILE_BASE}/files/public/${line.imageFileId}`}
              alt=""
              className="size-10 flex-none rounded-md border object-cover"
            />
          ) : (
            <div className="size-10 flex-none rounded-md bg-muted" />
          )}
          <span
            className={
              short > 0 ? 'break-keep' : 'break-keep text-muted-foreground'
            }
          >
            {line.name}
          </span>
        </div>
      </td>
      <td className="whitespace-nowrap text-right tabular-nums">
        <Qty value={line.qty} />
      </td>
      <td className="whitespace-nowrap text-right tabular-nums">
        {line.stock ? (
          <>
            <Qty value={freeStock(line.stock)} />
            {others > 0 && (
              <span className="block text-xs text-muted-foreground">
                창고 {Math.max(0, line.stock.onHand)} · 다른 주문 {others}
              </span>
            )}
          </>
        ) : (
          <Dash />
        )}
      </td>
      {short > 0 ? (
        <td className="whitespace-nowrap bg-muted text-[15px] font-extrabold">
          {short}개 부족
        </td>
      ) : (
        <td>
          <Dash />
        </td>
      )}
    </>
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
      return blocked ?? <>{shipment.reason ?? '-'}</>;
    }

    return (
      <>
        {blocked ??
          (shipment.reason && <span className="block">{shipment.reason}</span>)}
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
        (shipment.reason && <span className="block">{shipment.reason}</span>)}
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

export function OrderAgeCell({
  orderedAt,
  now,
}: {
  orderedAt: string | null | undefined;
  now: Date;
}) {
  const age = orderAgeOf(orderedAt, now);

  if (!age) return <>-</>;

  return (
    <>
      <span className="block">{age.dateText}</span>
      <span
        className={
          age.long
            ? 'block text-xs font-semibold text-amber-700'
            : 'block text-xs text-muted-foreground'
        }
      >
        {age.waitText}
      </span>
    </>
  );
}
