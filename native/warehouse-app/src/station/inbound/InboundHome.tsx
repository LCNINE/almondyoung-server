import type { ReactNode } from 'react';
import { Link } from '@tanstack/react-router';
import { useWarehouse } from '../../app/warehouse-context';
import { errorMessage } from '../../core/data/errorMessage';
import {
  useExpectedArrivals,
  usePutawayPending,
} from '../../domains/inbound/queries';
import {
  seoulDate,
  useReceiptHistory,
} from '../../domains/inbound/receiptHistory';
import type {
  InboundShipmentArrival,
  PurchaseOrderArrival,
} from '../../domains/inbound/types';
import { InboundTabs } from '../../domains/inbound/InboundTabs';
import { WarehousePicker } from '../../domains/warehouse/WarehousePicker';
import { TodayPutaways } from './TodayPutaways';

const CARD = 'overflow-hidden rounded-2xl border border-[#e3e6ea] bg-white';
const BADGE =
  'ml-auto rounded-full bg-[#f3e8ff] px-2.5 py-1 text-xs font-semibold text-[#7e22ce]';
const TIME = new Intl.DateTimeFormat('ko-KR', {
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
  timeZone: 'Asia/Seoul',
});

function eta(date: string | null) {
  return date ? date.slice(5).replace('-', '.') + ' 도착 예정' : '도착일 미정';
}

function CardFrame({
  label,
  top,
  no,
  badge,
  rows,
  first,
  more,
  action,
}: {
  label: string;
  top: string;
  no: string;
  badge: string;
  rows: Array<[string, string]>;
  first: string;
  more: string;
  action: ReactNode;
}) {
  return (
    <div aria-label={label} className={CARD}>
      <div className="flex items-center border-b border-[#eceef1] px-4 py-[13px]">
        <span className="min-w-0">
          <span className="block text-xs text-[#71717a]">{top}</span>
          <span className="block truncate text-base font-bold">{no}</span>
        </span>
        <span className={BADGE}>{badge}</span>
      </div>
      <div className="grid grid-cols-[64px_1fr] gap-y-2 px-4 py-2.5 text-sm">
        {rows.map(([k, v]) => (
          <span key={k} className="contents">
            <span className="text-[#8a94a6]">{k}</span>
            <span className="truncate font-semibold">{v}</span>
          </span>
        ))}
      </div>
      <div className="flex items-center gap-3 border-t border-[#eceef1] px-4 py-2.5">
        <span className="size-11 shrink-0 rounded-lg bg-[#f1f5f9]" />
        <span className="min-w-0">
          <span className="block truncate text-[15px] font-semibold">
            {first}
          </span>
          <span className="text-[13px] text-[#71717a]">{more}</span>
        </span>
      </div>
      <div className="px-4 pb-3.5">{action}</div>
    </div>
  );
}

const ACTION =
  'flex h-12 w-full items-center justify-center gap-2 rounded-[10px] bg-[#2563eb] text-[15px] font-semibold text-white';
const COUNT = 'rounded-full bg-black/20 px-2 py-0.5 text-xs text-[#fde047]';

function PoCard({ po }: { po: PurchaseOrderArrival }) {
  const open = po.lines.filter((line) => line.outstandingQty > 0);
  const kinds = po.lines.length;

  return (
    <CardFrame
      label={`발주 ${po.documentId}`}
      top={eta(po.expectedDate)}
      no={`발주 ${po.documentId.slice(0, 8)}`}
      badge="도착 대기"
      rows={[['거래처', po.supplier?.name ?? '거래처 없음']]}
      first={po.lines[0]?.skuName ?? '상품 없음'}
      more={`${kinds > 1 ? `외 ${kinds - 1}종 · ` : ''}${po.totalOutstandingQuantity}개`}
      action={
        <Link
          to="/inbound/purchase-orders/$poId"
          params={{ poId: po.documentId }}
          className={ACTION}
        >
          입고검수
          <span className={COUNT}>미검수 {open.length}종</span>
        </Link>
      }
    />
  );
}

function ShipmentCard({ shipment }: { shipment: InboundShipmentArrival }) {
  return (
    <CardFrame
      label={`선적 ${shipment.name}`}
      top={eta(shipment.expectedDate)}
      no={shipment.name}
      badge="선적"
      rows={[
        ['상자', `${shipment.receivedBoxes} / ${shipment.stockBoxes}개 받음`],
      ]}
      first="선적 상자"
      more={`남은 ${shipment.totalOutstandingQuantity}개`}
      action={
        <Link to="/inbound/boxes" className={ACTION}>
          상자 입고
        </Link>
      }
    />
  );
}

/** 입고 메뉴 첫 화면 — 발주·선적 카드, 적치 대기, 오늘 적치한 것, 오늘 입고 기록 */
export function InboundHome() {
  const { warehouseId, isSet } = useWarehouse();
  const arrivals = useExpectedArrivals(warehouseId);
  const pending = usePutawayPending(warehouseId, 'all');
  const day = seoulDate();
  const received = useReceiptHistory({
    warehouseId: warehouseId ?? '',
    startDate: day,
    endDate: day,
    status: 'posted',
    limit: 20,
    offset: 0,
  });
  const list = arrivals.data?.arrivals ?? [];
  const putItems = pending.data?.items ?? [];
  const log = received.data?.items ?? [];
  const muted = 'px-4 py-4 text-sm text-[#71717a]';

  if (!isSet)
    return (
      <div className="flex flex-col gap-4">
        <InboundTabs active="orders" />
        <div className={`${CARD} space-y-3 p-[22px]`}>
          <p className="text-[13px] text-[#71717a]">
            창고를 먼저 선택해 주세요.
          </p>
          <WarehousePicker />
        </div>
      </div>
    );

  return (
    <div className="flex flex-col gap-4">
      <InboundTabs active="orders" />
      <div className="grid grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)] items-start gap-4 max-[900px]:grid-cols-1">
        <div className="flex flex-col gap-4">
          <Link
            to="/inbound/quick"
            className="flex h-[50px] items-center justify-center gap-2 rounded-xl bg-[linear-gradient(90deg,#1fa35a,#178048)] text-base font-bold text-white"
          >
            간편 입고하기
          </Link>
          <Link
            to="/inbound/boxes"
            className="flex h-11 items-center justify-center rounded-xl border border-[#d4d7dd] bg-white text-sm font-semibold"
          >
            선적 상자 입고
          </Link>
          {arrivals.isError ? (
            <p role="alert" className="text-sm text-[#aa4037]">
              {errorMessage(arrivals.error, 'inbound')}
            </p>
          ) : arrivals.isLoading ? (
            <p className={muted}>불러오는 중…</p>
          ) : arrivals.data && list.length === 0 ? (
            <p className={`${CARD} px-6 py-10 text-center text-[#71717a]`}>
              입고 예정이 없어요
            </p>
          ) : (
            <div className="grid grid-cols-2 items-start gap-3.5 max-[700px]:grid-cols-1">
              {list.map((arrival) =>
                arrival.source === 'purchase_order' ? (
                  <PoCard key={arrival.documentId} po={arrival} />
                ) : (
                  <ShipmentCard
                    key={`shipment:${arrival.documentId}`}
                    shipment={arrival}
                  />
                )
              )}
            </div>
          )}
        </div>

        <div className="flex flex-col gap-4">
          {pending.isError && (
            <p role="alert" className="text-sm text-[#aa4037]">
              적치 대기를 불러오지 못했어요.{' '}
              {errorMessage(pending.error, 'inbound')}
            </p>
          )}
          {putItems.length > 0 && (
            <section aria-label="적치 대기" className={CARD}>
              <div className="border-b border-[#eceef1] px-4 py-[13px] text-[15px] font-bold">
                적치 대기
              </div>
              {putItems.slice(0, 6).map((item) => (
                <Link
                  key={item.lineId}
                  to="/putaway"
                  className="flex items-center gap-3 border-t border-[#f1f2f4] px-4 py-2.5 first:border-t-0"
                >
                  <span className="size-10 shrink-0 rounded-lg bg-[#f1f5f9]" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-semibold">
                      {item.skuName}
                    </span>
                    <span className="text-xs text-[#71717a]">
                      평소 선반 {item.usualLocationCode ?? '없음'}
                    </span>
                  </span>
                  <span className="text-xl font-extrabold">
                    {item.pendingQty}
                  </span>
                </Link>
              ))}
            </section>
          )}
          {warehouseId && <TodayPutaways warehouseId={warehouseId} />}
          <section aria-label="오늘 입고 기록" className={CARD}>
            <div className="border-b border-[#eceef1] px-[22px] py-4 text-base font-bold">
              오늘 입고 기록
              {received.data && received.data.total > log.length && (
                <Link
                  to="/inbound/history"
                  className="ml-2 text-[13px] font-normal text-[#2563eb]"
                >
                  최근 {log.length}건 · 전체 {received.data.total}건 보기
                </Link>
              )}
            </div>
            {received.isError && (
              <p role="alert" className="px-[22px] py-4 text-sm text-[#aa4037]">
                {errorMessage(received.error, 'inbound')}
              </p>
            )}
            {received.isLoading && (
              <p className="px-[22px] py-4 text-sm text-[#71717a]">
                불러오는 중…
              </p>
            )}
            {received.data && log.length === 0 && (
              <p className="px-[22px] py-4 text-sm text-[#71717a]">
                오늘 입고한 것이 없어요
              </p>
            )}
            {log.map((receipt) => (
              <div
                key={receipt.id}
                className="flex gap-3.5 border-t border-[#f1f2f4] px-[22px] py-3 text-sm first:border-t-0"
              >
                <span className="w-11 shrink-0 text-[#71717a]">
                  {TIME.format(new Date(receipt.occurredAt))}
                </span>
                <span className="min-w-0 flex-1 truncate">
                  {receipt.lines[0]?.skuName ?? '입고'}
                  {receipt.lines.length > 1
                    ? ` 외 ${receipt.lines.length - 1}종`
                    : ''}{' '}
                  {receipt.totalQuantity}개
                </span>
              </div>
            ))}
          </section>
        </div>
      </div>
    </div>
  );
}
