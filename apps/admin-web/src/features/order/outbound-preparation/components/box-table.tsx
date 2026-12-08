'use client';

import { Fragment, type ReactNode, useState } from 'react';
import { Checkbox } from '@/components/ui/checkbox';
import { splitShareText } from '@/features/order/fulfillments/detail/consolidation-sheet-model';
import { AllocationTierBadge } from '@/features/order/allocation-tier/allocation-tier-badge';
import type {
  PreparationBucket,
  PreparationBucketDto,
  PreparationLineDto,
} from '@/lib/types/dto/fulfillment';
import {
  APART_REASON_LABELS,
  BUCKET_LABELS,
  isShortLine,
  orderAgeOf,
  plannedOrderText,
  splitQuantities,
} from '../preparation-model';
import { freeStock } from '../blocked-copy';

// 상품 대표 이미지는 공개 파일이라 프록시 없이 file-service 공개 주소로 바로 받는다(재고 현황과 같은 방식)
const PUBLIC_FILE_BASE = (
  process.env.NEXT_PUBLIC_FILE_PUBLIC_URL ?? 'https://file.almondyoung.com'
).replace(/\/$/, '');

// 다 있는 상품만 든 상자는 이만큼만 펼쳐 두고 나머지는 눌러서 본다
const OPEN_LINES = 3;

type Shipment = PreparationBucketDto['shipments'][number];

export type BoxRow = { bucket: PreparationBucket; shipment: Shipment };

export type BoxSelection = {
  selected: Set<string>;
  busy: boolean;
  allChecked: boolean | 'indeterminate';
  allLabel: string;
  allDisabled: boolean;
  onToggle: (id: string, checked: boolean) => void;
  onToggleAll: (checked: boolean) => void;
};

const hasStock = (bucket: PreparationBucket) =>
  bucket === 'partial' || bucket === 'unavailable';

/** 내역보기 표: 상자 한 칸에 상품 한 줄씩. 주문정보·상태·기능은 상자 단위로 합친다 */
export function BoxTable({
  rows,
  now,
  showsBucket = false,
  selection,
  groupTitleAt,
  status,
  actions,
}: {
  rows: BoxRow[];
  now: Date;
  // 분류가 섞인 목록이면 주문정보에 분류 이름을 단다
  showsBucket?: boolean;
  selection?: BoxSelection;
  groupTitleAt?: (index: number) => ReactNode;
  status?: (row: BoxRow) => ReactNode;
  actions?: (row: BoxRow) => ReactNode;
}) {
  const [opened, setOpened] = useState<Set<string>>(() => new Set());
  const stock = rows.some((row) => hasStock(row.bucket));
  const columns =
    3 +
    (selection ? 1 : 0) +
    (stock ? 2 : 0) +
    (status ? 1 : 0) +
    (actions ? 1 : 0);
  const lineColumns = 2 + (stock ? 2 : 0);

  const toggleRest = (id: string) =>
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
            {selection && (
              <th className="w-10">
                <Checkbox
                  aria-label={selection.allLabel}
                  checked={selection.allChecked}
                  disabled={selection.busy || selection.allDisabled}
                  onCheckedChange={(checked) =>
                    selection.onToggleAll(checked === true)
                  }
                />
              </th>
            )}
            <th className="w-52">주문정보</th>
            <th>상품</th>
            <th className="w-16 text-right">주문</th>
            {stock && (
              <>
                <th className="w-32 text-right">쓸 수 있는 재고</th>
                <th className="w-24">부족</th>
              </>
            )}
            {status && <th className="w-56">상태</th>}
            {actions && <th className="w-32 text-center">기능</th>}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, index) => {
            const { bucket, shipment } = row;
            const { shown, rest } = linesOf(bucket, shipment.lines ?? []);
            const open = opened.has(shipment.shipmentId);
            const visible: (PreparationLineDto | null)[] = [
              ...shown,
              ...(open ? rest : []),
            ];

            if (visible.length === 0) visible.push(null);

            const span = visible.length + (rest.length > 0 ? 1 : 0);
            const title = groupTitleAt?.(index);

            return (
              <Fragment key={shipment.shipmentId}>
                {title && (
                  <tr className="bg-muted/50">
                    <td colSpan={columns} className="font-semibold">
                      {title}
                    </td>
                  </tr>
                )}
                {visible.map((line, lineIndex) => (
                  <tr key={lineIndex}>
                    {lineIndex === 0 && (
                      <>
                        {selection && (
                          <td rowSpan={span} className="align-top">
                            <Checkbox
                              aria-label={`${plannedOrderText(shipment)} 선택`}
                              checked={selection.selected.has(
                                shipment.shipmentId
                              )}
                              disabled={selection.busy}
                              onCheckedChange={(checked) =>
                                selection.onToggle(
                                  shipment.shipmentId,
                                  checked === true
                                )
                              }
                            />
                          </td>
                        )}
                        <td rowSpan={span} className="align-top">
                          <OrderInfo
                            row={row}
                            now={now}
                            showsBucket={showsBucket}
                          />
                        </td>
                      </>
                    )}
                    <LineCells
                      line={line}
                      fallback={shipment.itemSummary}
                      stock={stock}
                      dim={bucket === 'partial'}
                    />
                    {lineIndex === 0 && (
                      <>
                        {status && (
                          <td
                            rowSpan={span}
                            className="whitespace-normal text-[13px] text-muted-foreground"
                          >
                            {status(row)}
                          </td>
                        )}
                        {actions && (
                          <td rowSpan={span} className="text-center">
                            <div className="inline-flex flex-col items-stretch gap-1.5">
                              {actions(row)}
                            </div>
                          </td>
                        )}
                      </>
                    )}
                  </tr>
                ))}
                {rest.length > 0 && (
                  <tr>
                    <td colSpan={lineColumns} className="py-1.5">
                      <button
                        type="button"
                        className="text-[13px] text-muted-foreground hover:text-foreground"
                        aria-expanded={open}
                        onClick={() => toggleRest(shipment.shipmentId)}
                      >
                        {open
                          ? `${restLabel(bucket, shipment)} 접기 ▴`
                          : `${restLabel(bucket, shipment)} ${rest.length}종 보기 ▾`}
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

// 부분출고는 모자란 상품을, 그 밖은 앞 몇 줄을 펼쳐 두고 나머지를 접는다. 출고불가는 전부 모자라 다 보인다
function linesOf(
  bucket: PreparationBucket,
  lines: PreparationLineDto[]
): { shown: PreparationLineDto[]; rest: PreparationLineDto[] } {
  const short = lines.filter(isShortLine);

  if (bucket === 'partial' && short.length > 0) {
    return { shown: short, rest: lines.filter((line) => !isShortLine(line)) };
  }

  if (bucket === 'unavailable' || lines.length <= OPEN_LINES + 1) {
    return { shown: lines, rest: [] };
  }

  return { shown: lines.slice(0, OPEN_LINES), rest: lines.slice(OPEN_LINES) };
}

function restLabel(bucket: PreparationBucket, shipment: Shipment): string {
  return bucket === 'partial' &&
    (shipment.lines ?? []).some((line) => isShortLine(line))
    ? '다 있는 상품'
    : '나머지 상품';
}

function OrderInfo({
  row: { bucket, shipment },
  now,
  showsBucket,
}: {
  row: BoxRow;
  now: Date;
  showsBucket: boolean;
}) {
  const age = orderAgeOf(shipment.orderedAt, now);
  const lines = shipment.lines ?? [];

  return (
    <div className="flex flex-col gap-0.5 text-xs text-muted-foreground">
      {showsBucket && (
        <span className="font-semibold text-foreground">
          {BUCKET_LABELS[bucket]}
        </span>
      )}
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
      {shipment.recipient && <span>받는 분 {shipment.recipient.name}</span>}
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

// 상품·주문 칸, 재고를 보이는 표면 쓸 수 있는 재고·부족 칸까지. 줄이 없는 옛 응답은 상품 요약만
function LineCells({
  line,
  fallback,
  stock,
  dim,
}: {
  line: PreparationLineDto | null;
  fallback: string;
  stock: boolean;
  // 부분출고에서 다 있는 상품은 흐리게
  dim: boolean;
}) {
  const short = line ? Math.max(0, line.qty - line.reservedQty) : 0;
  const others = line?.stock
    ? Math.min(Math.max(0, line.stock.onHand), line.stock.reservedByOthers)
    : 0;

  return (
    <>
      <td>
        {line ? (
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
                dim && short === 0
                  ? 'break-keep text-muted-foreground'
                  : 'break-keep'
              }
            >
              {line.name}
            </span>
          </div>
        ) : (
          fallback
        )}
      </td>
      <td className="whitespace-nowrap text-right tabular-nums">
        {line ? <Qty value={line.qty} /> : <Dash />}
      </td>
      {stock && (
        <>
          <td className="whitespace-nowrap text-right tabular-nums">
            {line?.stock ? (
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
      )}
    </>
  );
}
