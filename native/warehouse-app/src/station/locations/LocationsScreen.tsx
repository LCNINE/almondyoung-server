import { useWorkAreaBlocked } from '../../core/operations/WorkBoundary';
import { useEffect, useRef, useState } from 'react';
import { Minus, Plus } from 'lucide-react';
import { useQuery } from '@tanstack/react-query';
import { useApiClient } from '../../core/data/ApiClientProvider';
import { LoadFailure } from '../../core/design/LoadFailure';
import { useWarehouse } from '../../app/warehouse-context';
import { WarehousePicker } from '../../domains/warehouse/WarehousePicker';
import { useLocationContents } from '../../domains/movement/useLocationContents';
import { useMoveStock } from '../../domains/movement/useMoveStock';
import type { LocationContentItem } from '../../domains/movement/types';
import {
  hasAllMatches,
  useLocationSearch,
} from '../../domains/warehouse/useLocationSearch';
import type { LocationItem } from '../../domains/warehouse/types';
import { useWorkRuntime } from '../../core/operations/OperationContext';
import { assertInboundWorkflowCapability } from '../../core/operations/useWorkCapabilities';
import { workSummary } from '../../core/operations/pendingWork';
import { errorMessage } from '../../core/data/errorMessage';
import { useScanner } from '../../core/hardware/scan/useScanner';
import {
  TIME_FORMAT,
  transitionLabel,
} from '../../domains/inventory/StockHistoryPanel';

interface Shelf {
  locationId: string;
  locationCode: string;
  locationName: string | null;
  isActive: boolean;
  skuCount: number;
  quantity: number;
  skuNames: string[];
}

interface ShelfChange {
  eventId: string;
  occurredAt: string;
  transitionType: string;
  skuName: string;
  quantity: number;
  reversal: boolean;
}

function useShelfHistory(locationId: string) {
  const api = useApiClient();

  return useQuery({
    queryKey: ['location-history', locationId],
    queryFn: () =>
      api.request<{ locationId: string; items: ShelfChange[] }>({
        path: `/inventory/stocks/location/${locationId}/history?limit=20`,
      }),
  });
}

function useShelves(warehouseId: string | null) {
  const api = useApiClient();

  return useQuery({
    queryKey: ['warehouse-shelves', warehouseId],
    enabled: warehouseId !== null,
    queryFn: () =>
      api.request<{ warehouseId: string; items: Shelf[] }>({
        path: `/inventory/stocks/shelves?warehouseId=${warehouseId}`,
      }),
  });
}

const CARD = 'rounded-2xl border border-[#e3e6ea] bg-white';
const ROW = 'grid grid-cols-[1fr_2fr_70px_80px_70px] items-center gap-3 px-5';

export function LocationsScreen() {
  const { warehouseId } = useWarehouse();
  const shelves = useShelves(warehouseId);
  const [term, setTerm] = useState('');
  const [openId, setOpenId] = useState<string | null>(null);

  if (!warehouseId) return <WarehousePicker />;

  const items = shelves.data?.items ?? [];
  const used = items.filter((s) => s.skuCount > 0).length;
  const stats = [
    ['전체 선반', items.length, '칸'],
    ['사용 중', used, '칸'],
    ['빈 선반', items.length - used, '칸'],
    ['보관 수량', items.reduce((sum, s) => sum + s.quantity, 0), '개'],
  ] as const;
  const q = term.trim().toLowerCase();
  const shown = q
    ? items.filter((s) =>
        [s.locationCode, s.locationName, ...s.skuNames].some((v) =>
          v?.toLowerCase().includes(q)
        )
      )
    : items;
  const open = items.find((s) => s.locationId === openId);

  return (
    <div className="space-y-4">
      <h1 className="sr-only">로케이션</h1>
      <div className="grid grid-cols-4 gap-3 max-[700px]:grid-cols-2">
        {stats.map(([label, value, unit]) => (
          <div key={label} aria-label={label} className={`${CARD} p-4`}>
            <div className="text-[13px] text-[#52525b]">{label}</div>
            <div className="mt-1.5 text-2xl font-extrabold">
              {shelves.data ? value : '-'}{' '}
              <span className="text-[13px] font-normal text-[#71717a]">
                {unit}
              </span>
            </div>
          </div>
        ))}
      </div>

      {shelves.isError && (
        <LoadFailure
          message="선반 목록을 불러오지 못했어요."
          error={shelves.error}
          retrying={shelves.isFetching}
          onRetry={() => void shelves.refetch()}
        />
      )}

      {open ? (
        <ShelfDetail
          shelf={open}
          warehouseId={warehouseId}
          onBack={() => setOpenId(null)}
        />
      ) : (
        <section aria-label="선반 목록" className={`${CARD} overflow-hidden`}>
          <div className="flex items-center gap-3 border-b border-[#eceef1] px-5 py-3">
            <input
              aria-label="선반 · 상품 검색"
              placeholder="선반 · 상품 검색"
              value={term}
              onChange={(e) => setTerm(e.target.value)}
              className="h-10 min-w-0 flex-1 rounded-lg border border-[#e4e4e7] px-3 text-sm"
            />
          </div>
          <div
            className={`${ROW} bg-[#fafafa] py-2.5 text-xs text-[#71717a] max-[700px]:hidden`}
          >
            <span>선반</span>
            <span>들어 있는 상품</span>
            <span className="text-right">종류</span>
            <span className="text-right">합계</span>
            <span />
          </div>
          {shelves.isLoading && (
            <p className="px-5 py-6 text-sm text-[#71717a]">불러오는 중…</p>
          )}
          {shelves.data && shown.length === 0 && (
            <p className="px-5 py-6 text-sm text-[#71717a]">
              {q ? '찾는 선반이 없어요.' : '등록된 선반이 없어요.'}
            </p>
          )}
          {shown.map((s) => (
            <div
              key={s.locationId}
              className={`${ROW} border-t border-[#f1f2f4] py-3 text-sm max-[700px]:grid-cols-[1fr_auto]`}
            >
              <span className="font-bold">
                {s.locationName || s.locationCode}
                {s.isActive ? null : (
                  <span className="ml-1.5 text-xs font-normal text-[#71717a]">
                    사용 중지
                  </span>
                )}
              </span>
              <span className="truncate text-[#52525b] max-[700px]:col-span-2 max-[700px]:row-start-2">
                {s.skuNames.length > 0
                  ? `${s.skuNames[0]}${s.skuCount > 1 ? ` 외 ${s.skuCount - 1}종` : ''}`
                  : '비어 있음'}
              </span>
              <span className="text-right max-[700px]:hidden">
                {s.skuCount}종
              </span>
              <span className="text-right font-bold max-[700px]:hidden">
                {s.quantity}개
              </span>
              <button
                type="button"
                aria-label={`${s.locationName || s.locationCode} 열기`}
                onClick={() => setOpenId(s.locationId)}
                className="h-9 rounded-lg bg-[#eaf2ff] px-3 text-sm text-[#2563eb] max-[700px]:col-start-2 max-[700px]:row-start-1"
              >
                열기
              </button>
            </div>
          ))}
        </section>
      )}
    </div>
  );
}

function ShelfDetail({
  shelf,
  warehouseId,
  onBack,
}: {
  shelf: Shelf;
  warehouseId: string;
  onBack(): void;
}) {
  const contents = useLocationContents(shelf.locationId);
  const history = useShelfHistory(shelf.locationId);
  const rows = (contents.data?.items ?? []).filter((i) => i.quantity > 0);
  const [moving, setMoving] = useState<LocationContentItem | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const shelfName = shelf.locationName || shelf.locationCode;

  return (
    <section
      aria-label={`${shelfName} 선반`}
      className="grid items-start gap-4 min-[1000px]:grid-cols-[minmax(0,1fr)_380px]"
    >
      <div className={`${CARD} overflow-hidden`}>
        <div className="flex items-center gap-3 border-b border-[#eceef1] px-5 py-3.5">
          <button
            type="button"
            onClick={onBack}
            className="text-sm font-semibold text-[#2563eb]"
          >
            ‹ 목록으로
          </button>
          <h2 className="text-base font-bold">
            {shelf.locationName || shelf.locationCode}
          </h2>
          <span className="ml-auto text-sm text-[#71717a]">
            {shelf.skuCount}종 · {shelf.quantity}개
          </span>
        </div>
        {contents.isError && (
          <div className="p-4">
            <LoadFailure
              message="선반 내용을 불러오지 못했어요."
              error={contents.error}
              retrying={contents.isFetching}
              onRetry={() => void contents.refetch()}
            />
          </div>
        )}
        {contents.isLoading && (
          <p className="px-5 py-6 text-sm text-[#71717a]">불러오는 중…</p>
        )}
        {contents.data && rows.length === 0 && (
          <p className="px-5 py-6 text-sm text-[#71717a]">
            비어 있는 선반이에요.
          </p>
        )}
        {rows.map((item) => (
          <div
            key={`${item.skuId}-${item.stockState}`}
            className="flex items-center gap-3 border-t border-[#f1f2f4] px-5 py-3 text-sm first:border-t-0"
          >
            <span className="min-w-0 flex-1">
              <span className="block truncate font-semibold">
                {item.skuName}
              </span>
              <span className="text-xs text-[#71717a]">
                {item.skuCode}
                {item.stockState === 'ON_HAND' ? '' : ' · 판매 불가'}
              </span>
            </span>
            <span className="font-bold text-[#4f6bed]">{item.quantity}개</span>
            {item.stockState === 'ON_HAND' ? (
              <button
                type="button"
                aria-label={`${item.skuName} 재고 이동`}
                disabled={!(item.generallyMovableQty > 0)}
                onClick={() => {
                  setDone(null);
                  setMoving(item);
                }}
                className="h-9 rounded-lg border border-[#e4e4e7] bg-white px-3 text-[13px] font-semibold text-[#18181b] hover:bg-[#eff6ff] disabled:opacity-40"
              >
                재고 이동
              </button>
            ) : null}
          </div>
        ))}
      </div>

      <div className="space-y-4">
        {done ? (
          <p
            role="status"
            className="rounded-xl bg-[#f0fdf4] px-4 py-3 text-sm font-semibold text-[#15803d]"
          >
            {done}
          </p>
        ) : null}
        {moving ? (
          <MovePanel
            key={`${moving.skuId}-${moving.stockState}`}
            shelf={shelf}
            item={moving}
            warehouseId={warehouseId}
            onClose={() => setMoving(null)}
            onDone={(message) => {
              setMoving(null);
              setDone(message);
            }}
          />
        ) : (
          <div className={`${CARD} px-5 py-4`}>
            <h3 className="text-[15px] font-bold">재고 이동</h3>
            <p className="mt-1 text-[13px] text-[#71717a]">
              왼쪽 상품 줄의 재고 이동을 누르면 여기서 수량과 받을 선반을 고를
              수 있어요
            </p>
          </div>
        )}
        <div className={`${CARD} overflow-hidden`}>
          <div className="border-b border-[#eceef1] bg-[#fafafa] px-5 py-2.5 text-sm font-bold">
            최근 변동
          </div>
          {history.isError && (
            <div className="p-4">
              <LoadFailure
                message="최근 변동을 불러오지 못했어요."
                error={history.error}
                retrying={history.isFetching}
                onRetry={() => void history.refetch()}
              />
            </div>
          )}
          {history.isLoading && (
            <p className="px-5 py-4 text-sm text-[#71717a]">불러오는 중…</p>
          )}
          {history.data && history.data.items.length === 0 && (
            <p className="px-5 py-4 text-sm text-[#71717a]">
              변동 기록이 없어요.
            </p>
          )}
          <ul aria-label="최근 변동">
            {history.data?.items.map((e) => (
              <li
                key={e.eventId}
                className="flex items-center gap-3 border-t border-[#f1f2f4] px-5 py-2.5 text-sm first:border-t-0"
              >
                <span className="w-[86px] shrink-0 text-xs text-[#71717a] tabular-nums">
                  {TIME_FORMAT.format(new Date(e.occurredAt))}
                </span>
                <span className="w-[92px] shrink-0">
                  {transitionLabel(e.transitionType)}
                  {e.reversal ? ' (되돌림)' : ''}
                </span>
                <span className="min-w-0 flex-1 truncate">{e.skuName}</span>
                <span
                  className={`font-bold tabular-nums ${e.quantity > 0 ? 'text-[#2563eb]' : e.quantity < 0 ? 'text-[#dc2626]' : 'text-[#71717a]'}`}
                >
                  {e.quantity > 0
                    ? `+${e.quantity}`
                    : e.quantity === 0
                      ? '상태 변경'
                      : e.quantity}
                </span>
              </li>
            ))}
          </ul>
        </div>
      </div>
    </section>
  );
}

function MovePanel({
  shelf,
  item,
  warehouseId,
  onClose,
  onDone,
}: {
  shelf: Shelf;
  item: LocationContentItem;
  warehouseId: string;
  onClose(): void;
  onDone(message: string): void;
}) {
  const runtime = useWorkRuntime();
  const move = useMoveStock();
  const blocked = useWorkAreaBlocked('movement');
  const max = item.generallyMovableQty;
  const [qty, setQtyValue] = useState(Math.min(1, max));
  const [term, setTerm] = useState('');
  const [dest, setDestValue] = useState<LocationItem | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [checked, setChecked] = useState<{ code: string; at: number } | null>(
    null
  );
  const [destNotice, setDestNotice] = useState<string | null>(null);
  const [idempotencyKey, setIdempotencyKey] = useState(() =>
    crypto.randomUUID()
  );
  // 입력이 바뀌면 다른 이동이다 — 키를 새로 받고, 확인을 기다리던 옛 요청은 보내지 않는다
  const revision = useRef(0);
  const changeIntent = () => {
    revision.current += 1;
    setIdempotencyKey(crypto.randomUUID());
  };
  const setQty = (next: (q: number) => number) => {
    changeIntent();
    setQtyValue(next);
  };
  const setDest = (next: LocationItem) => {
    setChecked(null);
    setDestNotice(null);
    if (next.id === dest?.id) return;
    changeIntent();
    setDestValue(next);
  };
  useEffect(
    () => () => {
      revision.current += 1;
    },
    []
  );
  const search = useLocationSearch(warehouseId, term, 'movement-destination', {
    listWhenEmpty: true,
  });
  const candidates = (search.data?.items ?? [])
    .filter((l) => l.id !== shelf.locationId)
    .slice(0, 8);
  const shelfName = shelf.locationName || shelf.locationCode;

  const rejectScan = (message: string) => {
    setDestNotice(message);
    if (!dest) return;
    changeIntent();
    setDestValue(null);
  };
  const changeTerm = (next: string) => {
    setTerm(next);
    setChecked(null);
    setDestNotice(null);
  };

  useScanner((e) => {
    changeTerm(e.code);
    setChecked({ code: e.code.trim(), at: Date.now() });
  });
  useEffect(() => {
    const code = term.trim();
    if (!code) return;

    if (code === shelf.locationCode) {
      if (checked?.code === code)
        rejectScan('출발 위치와 다른 로케이션을 선택하세요.');

      return;
    }

    const hit = (search.data?.items ?? []).find((l) => l.code === code);
    if (hit) {
      setDest(hit);

      return;
    }

    if (
      checked?.code === code &&
      search.isSuccess &&
      hasAllMatches(search.data) &&
      !search.isFetching &&
      !search.isPlaceholderData
    )
      rejectScan('등록된 도착 로케이션을 선택하세요.');
  }, [
    term,
    checked,
    search.data,
    search.isSuccess,
    search.isFetching,
    search.isPlaceholderData,
  ]);

  async function submit() {
    if (!dest || !runtime || move.isPending || blocked) return;
    setError(null);
    const started = revision.current;
    try {
      await assertInboundWorkflowCapability(runtime);
      if (started !== revision.current) return;
      await move.mutateAsync({
        warehouseId,
        skuId: item.skuId,
        fromLocationId: shelf.locationId,
        toLocationId: dest.id,
        quantity: qty,
        reason: '재배치',
        idempotencyKey,
        summary: workSummary([{ name: item.skuName, quantity: qty }]),
      });
      onDone(`${item.skuName} ${qty}개를 ${dest.code} 로 옮겼어요`);
    } catch (e) {
      if (started === revision.current) setError(errorMessage(e, 'movement'));
    }
  }

  return (
    <section
      aria-label={`${item.skuName} 옮기기`}
      className="rounded-2xl bg-white p-5 shadow-[inset_0_0_0_2px_#2563eb]"
    >
      <h3 className="text-[17px] font-bold">{item.skuName} 옮기기</h3>
      <p className="mt-1 text-[13px] text-[#71717a]">
        {shelfName} 에서 꺼낼 수량과 받을 선반을 고르세요
      </p>

      <div className="mt-4 flex items-center gap-2">
        <button
          type="button"
          aria-label="수량 줄이기"
          disabled={qty <= 1}
          onClick={() => setQty((q) => Math.max(1, q - 1))}
          className="grid h-11 w-11 place-items-center rounded-xl border border-[#e4e4e7] disabled:opacity-40"
        >
          <Minus className="h-4 w-4" aria-hidden />
        </button>
        <span className="min-w-[56px] text-center text-[26px] font-extrabold tabular-nums">
          {qty}
        </span>
        <button
          type="button"
          aria-label="수량 늘리기"
          disabled={qty >= max}
          onClick={() => setQty((q) => Math.min(max, q + 1))}
          className="grid h-11 w-11 place-items-center rounded-xl border border-[#e4e4e7] disabled:opacity-40"
        >
          <Plus className="h-4 w-4" aria-hidden />
        </button>
        <span className="text-sm text-[#71717a]">/ {max}개</span>
        <button
          type="button"
          onClick={() => setQty(() => max)}
          className="ml-auto h-9 rounded-lg bg-[#f5f6f8] px-3 text-[13px] font-semibold"
        >
          전부
        </button>
      </div>

      <div className="mt-4">
        <p className="text-[13px] font-semibold">받을 선반</p>
        <input
          aria-label="받을 선반 검색"
          placeholder="선반 바코드를 찍거나 검색하세요"
          value={term}
          onChange={(e) => changeTerm(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter')
              setChecked({ code: term.trim(), at: Date.now() });
          }}
          className="mt-2 h-10 w-full rounded-lg border border-[#e4e4e7] px-3 text-sm"
        />
        {search.isError ? (
          <LoadFailure
            className="mt-2 text-xs"
            message="선반 목록을 불러오지 못했어요."
            error={search.error}
            retrying={search.isFetching}
            onRetry={() => void search.refetch()}
          />
        ) : null}
        <div className="mt-2 grid grid-cols-4 gap-1.5">
          {candidates.map((l) => (
            <button
              key={l.id}
              type="button"
              aria-label={`${l.code} 고르기`}
              aria-pressed={dest?.id === l.id}
              onClick={() => setDest(l)}
              className={`h-10 truncate rounded-lg px-2 text-[13px] font-semibold ${dest?.id === l.id ? 'bg-[#2563eb] text-white' : 'bg-[#f5f6f8] text-[#18181b]'}`}
            >
              {l.code}
            </button>
          ))}
        </div>
      </div>

      {destNotice ? (
        <p role="alert" className="mt-3 text-sm text-[#dc2626]">
          {destNotice}
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="mt-3 text-sm text-[#dc2626]">
          {error}
        </p>
      ) : null}

      <div className="mt-5 grid grid-cols-[auto_1fr] gap-2">
        <button
          type="button"
          onClick={onClose}
          className="h-12 rounded-xl border border-[#e4e4e7] px-4 text-sm font-semibold"
        >
          취소
        </button>
        <button
          type="button"
          disabled={!dest || !runtime || move.isPending || blocked}
          onClick={() => void submit()}
          className="h-12 rounded-xl bg-[#18181b] text-sm font-bold text-white disabled:opacity-40"
        >
          {dest ? `${dest.code} 로 ${qty}개 옮기기` : '받을 선반을 고르세요'}
        </button>
      </div>
      {blocked ? (
        <p role="status" className="text-xs text-[#71717a]">
          남은 이동 작업을 먼저 확인하세요
        </p>
      ) : null}
    </section>
  );
}
