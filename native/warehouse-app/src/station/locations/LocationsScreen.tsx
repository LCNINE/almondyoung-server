import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useApiClient } from '../../core/data/ApiClientProvider';
import { LoadFailure } from '../../core/design/LoadFailure';
import { useWarehouse } from '../../app/warehouse-context';
import { WarehousePicker } from '../../domains/warehouse/WarehousePicker';
import { useLocationContents } from '../../domains/movement/useLocationContents';

interface Shelf {
  locationId: string;
  locationCode: string;
  locationName: string | null;
  isActive: boolean;
  skuCount: number;
  quantity: number;
  skuNames: string[];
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
        <ShelfDetail shelf={open} onBack={() => setOpenId(null)} />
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

function ShelfDetail({ shelf, onBack }: { shelf: Shelf; onBack(): void }) {
  const contents = useLocationContents(shelf.locationId);
  const rows = (contents.data?.items ?? []).filter((i) => i.quantity > 0);

  return (
    <section
      aria-label={`${shelf.locationName || shelf.locationCode} 선반`}
      className={`${CARD} overflow-hidden`}
    >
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
            <span className="block truncate font-semibold">{item.skuName}</span>
            <span className="text-xs text-[#71717a]">
              {item.skuCode}
              {item.stockState === 'ON_HAND' ? '' : ' · 판매 불가'}
            </span>
          </span>
          <span className="font-bold text-[#4f6bed]">{item.quantity}개</span>
        </div>
      ))}
    </section>
  );
}
