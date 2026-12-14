import { useState, type ReactNode } from 'react';
import { useQueries } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { useWarehouse } from '../../app/warehouse-context';
import { useWorkerIdentity } from '../../app/useWorkerIdentity';
import { useApiClient } from '../../core/data/ApiClientProvider';
import { useReceivingReturns } from '../../domains/customer-returns/api';
import {
  seoulDate,
  useReceiptHistory,
} from '../../domains/inbound/receiptHistory';
import {
  useExpectedArrivals,
  usePutawayPending,
} from '../../domains/inbound/queries';
import { seoulDayStart } from '../../domains/outbound/batchStatus';
import { useBatchesCreatedSince } from '../../domains/outbound/queries';
import { usePendingRefills } from '../../domains/outbound/refills';
import {
  fetchBatchLabelStates,
  fetchBatchWorkItems,
  type BatchWorkItem,
} from '../../domains/outbound/waybillLabel';
import { useMyReturnBin } from '../../domains/returns/myReturnBin';
import { WarehouseDialog } from '../../domains/warehouse/WarehouseDialog';
import { TodayPutaways } from '../inbound/TodayPutaways';
import {
  batchRowOf,
  cancelWaitCount,
  outboundTotals,
  putawayTotals,
  returnTotals,
} from './homeStats';

const CARD = 'rounded-xl border border-[#e4e4e7] bg-white';
const NO_FILTER = { q: '', barcode: '' };
const TIME = new Intl.DateTimeFormat('ko-KR', {
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
  timeZone: 'Asia/Seoul',
});

function today() {
  const d = new Date();

  return `${d.getFullYear()}.${String(d.getMonth() + 1).padStart(2, '0')}.${String(d.getDate()).padStart(2, '0')}`;
}

export function StationHome({ handheld = false }: { handheld?: boolean }) {
  const worker = useWorkerIdentity();
  const { warehouseId, warehouseName } = useWarehouse();
  const [picking, setPicking] = useState(false);

  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center gap-3.5">
        <div className="text-xl font-extrabold text-[#18181b]">
          {worker.status === 'ready' ? `${worker.identity.name}님 ` : ''}
          <span className="text-sm font-normal text-[#71717a]">{today()}</span>
        </div>
        <button
          type="button"
          onClick={() => setPicking(true)}
          className="ml-auto flex h-[42px] items-center gap-2.5 rounded-[10px] border border-[#d4d7dd] bg-white px-3.5 text-[15px] text-[#18181b]"
        >
          <svg
            viewBox="0 0 24 24"
            width="18"
            height="18"
            fill="none"
            stroke="#6b7280"
            strokeWidth="1.8"
            aria-hidden
          >
            <path d="M3 10l9-6 9 6v10H3zM7 20v-6h10v6" />
          </svg>
          {warehouseName ?? '창고 선택'}
          <svg
            viewBox="0 0 24 24"
            width="16"
            height="16"
            fill="none"
            stroke="#6b7280"
            strokeWidth="2"
            aria-hidden
          >
            <path d="M9 5l7 7-7 7" />
          </svg>
        </button>
      </div>
      {warehouseId && (
        <HomeBoard warehouseId={warehouseId} handheld={handheld} />
      )}
      {picking && <WarehouseDialog onClose={() => setPicking(false)} />}
    </div>
  );
}

function Title({
  children,
  action,
}: {
  children: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className="flex h-9 items-center gap-1.5 text-base font-bold text-[#18181b]">
      <span className="size-1.5 rounded-full bg-[#2a7ef5]" />
      {children}
      {action}
    </div>
  );
}

function Stat({
  label,
  value,
  unit,
  to,
  more = false,
}: {
  label: string;
  value: number | null;
  unit: string;
  to?: string;
  more?: boolean;
}) {
  const Box = to ? Link : 'div';

  return (
    <Box
      to={to}
      className="rounded-[10px] bg-[#f4f6f9] p-3.5 text-left text-[#18181b]"
    >
      <span className="block text-[13px] whitespace-nowrap text-[#52525b]">
        {label}
      </span>
      <span className="mt-1.5 block text-2xl font-extrabold">
        {value === null ? '-' : `${value}${more ? '+' : ''}`}{' '}
        <span className="text-[13px] font-normal text-[#71717a]">{unit}</span>
      </span>
    </Box>
  );
}

function HomeBoard({
  warehouseId,
  handheld,
}: {
  warehouseId: string;
  handheld: boolean;
}) {
  const api = useApiClient();
  const navigate = useNavigate();
  const since = useBatchesCreatedSince(warehouseId, seoulDayStart(new Date()));
  const batches = (since.data ?? []).filter(
    (batch) => batch.status !== 'canceled'
  );
  const work = useQueries({
    queries: batches.map((batch) => ({
      queryKey: ['batch-work-items', batch.id],
      refetchInterval: (query: { state: { data?: BatchWorkItem[] } }) =>
        query.state.data &&
        batchRowOf(batch.id, query.state.data).status === '출고 완료'
          ? false
          : 10_000,
      queryFn: () => fetchBatchWorkItems(api, batch.id),
    })),
  });
  const labels = useQueries({
    queries: batches.map((batch) => ({
      queryKey: ['waybill-label-states', batch.id],
      refetchInterval: 30_000,
      queryFn: () => fetchBatchLabelStates(api, batch.id),
    })),
  });
  const refills = usePendingRefills(warehouseId);
  const arrivals = useExpectedArrivals(warehouseId);
  const pending = usePutawayPending(warehouseId, 'all');
  const returns = useReceivingReturns(warehouseId, NO_FILTER);
  const bin = useMyReturnBin(warehouseId);
  const day = seoulDate();
  const received = useReceiptHistory({
    warehouseId,
    startDate: day,
    endDate: day,
    status: 'posted',
    limit: 1,
    offset: 0,
  });

  const rows = batches.map((batch, i) => {
    const items = work[i]?.data;

    return { batch, row: items ? batchRowOf(batch.id, items) : null };
  });
  const loaded = since.data !== undefined && rows.every(({ row }) => row);
  const out = outboundTotals(rows.flatMap(({ row }) => (row ? [row] : [])));
  const waiting = rows
    .filter(({ batch }) => batch.startedAt !== null)
    .reduce((sum, { row }) => sum + (row ? row.total - row.done : 0), 0);
  const cancelWait = labels.every((q) => q.data)
    ? cancelWaitCount(labels.flatMap((q) => q.data ?? []))
    : null;
  const putItems = pending.data?.items ?? [];
  const put = putawayTotals(putItems);
  const putMore = pending.hasNextPage || pending.data?.truncated === true;
  const ret = returnTotals(returns.data?.items ?? []);
  const retMore =
    returns.data !== undefined &&
    returns.data.total > returns.data.items.length;
  const poArrivals = (arrivals.data?.arrivals ?? []).filter(
    (a) => a.source === 'purchase_order'
  );

  return (
    <div className="grid grid-cols-[minmax(0,1.65fr)_minmax(0,1fr)] items-stretch gap-4 max-[700px]:grid-cols-1">
      <div className="flex flex-col gap-4">
        <section aria-label="출고 현황" className={`${CARD} px-[22px] py-5`}>
          <Title>출고 현황</Title>
          <div className="mt-4 flex items-center gap-[26px] max-[700px]:flex-wrap max-[700px]:gap-4">
            <div
              className="flex size-[120px] shrink-0 items-center justify-center rounded-full"
              style={{
                background: `conic-gradient(#2a7ef5 0 ${out.pct}%, #e6ecf5 ${out.pct}% 100%)`,
              }}
            >
              <div className="flex size-[92px] items-center justify-center rounded-full bg-white text-[22px] font-extrabold text-[#2a7ef5]">
                {loaded ? `${out.pct}%` : '-'}
              </div>
            </div>
            <div className="w-[190px] shrink-0">
              <div className="text-sm text-[#52525b]">금일 출고 완료</div>
              <div className="mt-1.5 text-[32px] font-extrabold">
                <span className="text-[#2a7ef5]">
                  {loaded ? out.shipped : '-'}
                </span>{' '}
                / {loaded ? out.planned : '-'}{' '}
                <span className="text-sm font-normal text-[#71717a]">건</span>
              </div>
            </div>
            <div className="grid flex-1 grid-cols-4 gap-2 max-[700px]:basis-full max-[700px]:grid-cols-2">
              <Stat
                label="남은 출고"
                value={loaded ? out.planned - out.shipped : null}
                unit="건"
                to="/outbound/batches"
              />
              <Stat
                label="검수 대기"
                value={loaded ? waiting : null}
                unit="건"
                to="/outbound"
              />
              <Stat
                label="결품 · 보충 대기"
                value={refills.data?.length ?? null}
                unit="건"
                to="/outbound"
              />
              <Stat
                label="취소 대기"
                value={cancelWait}
                unit="건"
                to="/outbound/batches"
              />
            </div>
          </div>
        </section>

        <section aria-label="검수할 배치" className={`${CARD} overflow-hidden`}>
          <div className="flex items-center border-b border-[#eceef1] px-[22px] py-4">
            <span className="text-base font-bold">검수할 배치</span>
            <Link
              to="/outbound"
              className="ml-auto flex h-[38px] w-[140px] items-center justify-center rounded-lg bg-[#0d9488] text-sm font-semibold text-white"
            >
              출고검수 시작
            </Link>
          </div>
          <div className="grid grid-cols-[1.1fr_1fr_1.6fr_1fr_140px] gap-x-3 bg-[#f7f8fa] px-[22px] py-2.5 text-[13px] text-[#71717a]">
            <span>배치</span>
            <span>출력</span>
            <span>진행</span>
            <span>상태</span>
            <span />
          </div>
          <div className="max-h-[268px] overflow-auto">
            {rows.length === 0 && (
              <p className="px-[22px] py-6 text-sm text-[#71717a]">
                오늘 만든 배치가 없어요
              </p>
            )}
            {rows.map(({ batch, row }) => (
              <div
                key={batch.id}
                className="grid grid-cols-[1.1fr_1fr_1.6fr_1fr_140px] items-center gap-x-3 border-t border-[#f1f2f4] px-[22px] py-3.5 text-[15px]"
              >
                <b>{batch.batchNumber}</b>
                <span className="text-[#52525b]">
                  {batch.createdAt
                    ? TIME.format(new Date(batch.createdAt))
                    : '-'}
                </span>
                <span>
                  {row ? `송장 ${row.done} / ${row.total}건 출고` : '-'}
                </span>
                <span>
                  <span className="rounded-md bg-[#f1f2f4] px-2.5 py-1 text-[13px] font-semibold">
                    {row?.status ?? '불러오는 중'}
                  </span>
                </span>
                <button
                  type="button"
                  hidden={handheld}
                  disabled={
                    batch.status !== 'created' && batch.status !== 'picking'
                  }
                  onClick={() =>
                    void navigate({
                      to: '/outbound/batches',
                      state: { batchId: batch.id },
                    })
                  }
                  className={`h-[38px] rounded-lg bg-[#0d9488] text-sm font-semibold text-white disabled:bg-[#a1a1aa]`}
                >
                  배치 보기
                </button>
              </div>
            ))}
          </div>
        </section>

        <section
          aria-label="적치 대기 상품"
          className={`${CARD} overflow-hidden`}
        >
          <div className="border-b border-[#eceef1] px-[22px] py-4 text-base font-bold">
            적치 대기 상품
          </div>
          {putItems.length === 0 && (
            <p className="px-[22px] py-6 text-sm text-[#71717a]">
              적치할 상품이 없어요
            </p>
          )}
          {putItems.slice(0, 5).map((item) => (
            <Link
              key={item.lineId}
              to="/putaway"
              className="flex items-center gap-3 border-t border-[#f1f2f4] px-[22px] py-3.5 first:border-t-0"
            >
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate text-[15px] font-semibold">
                  {item.skuName}
                </span>
                <span className="text-[13px] text-[#71717a]">
                  평소 선반 {item.usualLocationCode ?? '없음'}
                </span>
              </span>
              <span className="text-lg font-extrabold">
                {item.pendingQty}
                <span className="text-[13px] font-normal text-[#71717a]">
                  {' '}
                  개
                </span>
              </span>
              <span className="rounded-lg bg-[#2563eb] px-3.5 py-2 text-sm font-semibold text-white">
                적치하기
              </span>
            </Link>
          ))}
          <div className="px-[22px] pb-4">
            <TodayPutaways warehouseId={warehouseId} />
          </div>
        </section>
      </div>

      <div className="flex flex-col gap-4">
        <section aria-label="입고 현황" className={`${CARD} px-[22px] py-5`}>
          <Title
            action={
              <Link
                to="/inbound/quick"
                className="ml-auto rounded-lg border border-[#d4d7dd] px-3 py-1.5 text-sm font-semibold"
              >
                간편 입고
              </Link>
            }
          >
            입고 현황
          </Title>
          <div className="mt-3 grid grid-cols-2 gap-2">
            <Stat
              label="도착 예정 발주"
              value={arrivals.data ? poArrivals.length : null}
              unit="건"
              to="/inbound"
            />
            <Stat
              label="오늘 입고"
              value={received.data?.total ?? null}
              unit="건"
              to="/inbound/history"
            />
            <Stat
              label="적치 대기"
              value={pending.data ? put.qty : null}
              more={putMore}
              unit="개"
              to="/putaway"
            />
            <Stat
              label="적치 대기 상품"
              value={pending.data ? put.kinds : null}
              more={putMore}
              unit="종"
              to="/putaway"
            />
          </div>
          <div className="mt-3 flex flex-col">
            {poArrivals.slice(0, 4).map((po) => (
              <div
                key={po.documentId}
                className="flex items-center gap-3 border-t border-[#f1f2f4] py-3"
              >
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate text-[15px] font-semibold">
                    {po.supplier?.name ?? '공급처 없음'}
                  </span>
                  <span className="text-[13px] text-[#71717a]">
                    {po.totalOutstandingQuantity}개 ·{' '}
                    {po.expectedDate ?? '도착일 미정'}
                  </span>
                </span>
                <Link
                  to="/inbound/purchase-orders/$poId"
                  params={{ poId: po.documentId }}
                  className="rounded-lg bg-[#2563eb] px-3.5 py-2 text-sm font-semibold text-white"
                >
                  입고검수
                </Link>
              </div>
            ))}
          </div>
        </section>

        <section aria-label="반품 현황" className={`${CARD} px-[22px] py-5`}>
          <Title>반품 현황</Title>
          <div className="mt-3 grid grid-cols-3 gap-2">
            <Stat
              label="도착 대기"
              value={returns.data ? ret.arrive : null}
              more={retMore}
              unit="건"
              to={handheld ? undefined : '/customer-returns'}
            />
            <Stat
              label="검수 대기"
              value={returns.data ? ret.inspect : null}
              more={retMore}
              unit="건"
              to={handheld ? undefined : '/customer-returns'}
            />
            <Stat
              label="선반 복귀 대기"
              value={bin.data ? bin.data.items.length : null}
              unit="건"
              to="/returns/putaway"
            />
          </div>
        </section>
      </div>
    </div>
  );
}
