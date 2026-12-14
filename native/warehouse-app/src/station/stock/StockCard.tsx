import { useState } from 'react';
import { Link } from '@tanstack/react-router';
import { useWarehouse } from '../../app/warehouse-context';
import { useWorkPermissions } from '../../core/operations/useWorkCapabilities';
import { LoadFailure } from '../../core/design/LoadFailure';
import { SkuLabelPrintPanel } from '../../domains/labels/SkuLabelPrintPanel';
import { SkuThumbnail } from '../../domains/inventory/SkuInfoSheet';
import type { SkuSearchItem } from '../../domains/inventory/types';
import {
  useSkuWarehouseStock,
  useSystemLocations,
} from '../../domains/inventory/useSkuDetail';

/** 스테이션 재고 조회의 상품 카드 — 고른 창고 기준 수량과 선반별 수량, 조정·이동·라벨 */
export function StockCard({
  item,
  onOpen,
}: {
  item: SkuSearchItem;
  onOpen(): void;
}) {
  const { warehouseId } = useWarehouse();
  const stock = useSkuWarehouseStock(item.id, warehouseId);
  const system = useSystemLocations(warehouseId);
  const [labelOpen, setLabelOpen] = useState(false);
  const inbound = new Set(
    (system.data?.items ?? [])
      .filter((l) => l.systemRole === 'inbound_default')
      .map((l) => l.id)
  );
  const rows = (stock.data?.details ?? []).filter(
    (row) => row.stockState === 'ON_HAND' && row.quantity > 0
  );
  const located = stock.data !== undefined && system.data !== undefined;
  const shelves = located
    ? rows.filter((row) => !inbound.has(row.locationId))
    : [];
  const put = located
    ? rows
        .filter((row) => inbound.has(row.locationId))
        .reduce((sum, row) => sum + row.quantity, 0)
    : null;
  const summary = stock.data?.summary;
  const permissions = useWorkPermissions();
  const adjustDenied =
    !permissions.isError && permissions.data?.stockAdjust === false;
  const failed = stock.isError ? stock : system.isError ? system : null;
  const num = (v: number | null | undefined) =>
    stock.data ? String(v ?? 0) : '-';

  return (
    <div
      aria-label={item.name}
      className="overflow-hidden rounded-2xl border border-[#e3e6ea] bg-white"
    >
      <div className="flex items-center gap-3 px-4 py-3.5">
        <SkuThumbnail
          fileIds={item.imageFileIds}
          className="size-[52px] shrink-0 rounded-[10px]"
        />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-base font-bold">
            {item.name}
          </span>
          <span className="mt-1 flex gap-1.5 text-xs">
            <span className="rounded-md bg-[#eef2f7] px-2 py-0.5">
              <b className="text-[#1e3a8a]">SKU</b> {item.code}
            </span>
            {item.optionKey ? (
              <span className="truncate rounded-md bg-[#eef2f7] px-2 py-0.5">
                {item.optionKey}
              </span>
            ) : null}
          </span>
        </span>
        <button
          type="button"
          aria-label={`${item.name} 재고 상세`}
          onClick={onOpen}
          className="flex h-9 items-center rounded-lg bg-[#eaf2ff] px-2.5 text-sm text-[#2563eb]"
        >
          상세 ›
        </button>
      </div>
      <div className="grid grid-cols-4 border-t border-[#eceef1] text-center">
        {(
          [
            ['현재고', num(summary?.currentQuantity), ''],
            ['출고 예약', num(summary?.reservedQuantity), ''],
            ['가용', num(summary?.availableQuantity), 'text-[#2563eb]'],
            [
              '적치 대기',
              put === null ? '-' : String(put),
              put ? 'text-[#d97706]' : '',
            ],
          ] as const
        ).map(([label, value, tone]) => (
          <div key={label} aria-label={label} className="py-2.5">
            <div className={`text-xs ${tone}`}>{label}</div>
            <div className={`mt-0.5 text-[22px] font-extrabold ${tone}`}>
              {value}
            </div>
          </div>
        ))}
      </div>
      {shelves.length > 0 && (
        <div className="flex flex-col gap-1.5 border-t border-[#eceef1] bg-[#f7f8fa] px-3 py-2">
          {shelves.map((row) => (
            <div
              key={row.locationId}
              className="flex items-center rounded-[10px] bg-white px-3 py-2 text-sm"
            >
              {row.locationName || row.locationCode}
              <span className="ml-auto font-bold text-[#4f6bed]">
                {row.quantity}
              </span>
            </div>
          ))}
        </div>
      )}
      {failed && (
        <div className="border-t border-[#eceef1] p-3">
          <LoadFailure
            message="재고를 불러오지 못했어요."
            error={failed.error}
            retrying={failed.isFetching}
            onRetry={() => void failed.refetch()}
          />
        </div>
      )}
      <div className="grid grid-cols-3 gap-2 border-t border-[#eceef1] p-3">
        <Link
          to="/inventory/$sku/adjust"
          params={{ sku: item.id }}
          disabled={adjustDenied}
          aria-disabled={adjustDenied || undefined}
          className="flex h-11 items-center justify-center rounded-[10px] bg-[#2563eb] text-sm text-white aria-disabled:opacity-40"
        >
          재고 조정
        </Link>
        <Link
          to="/movement"
          className="flex h-11 items-center justify-center rounded-[10px] bg-[#eef1f5] text-sm"
        >
          재고 이동
        </Link>
        <button
          type="button"
          aria-expanded={labelOpen}
          onClick={() => setLabelOpen((open) => !open)}
          className="h-11 rounded-[10px] bg-[#079669] text-sm text-white"
        >
          라벨 출력
        </button>
      </div>
      {labelOpen && (
        <div className="border-t border-[#eceef1] p-3">
          <SkuLabelPrintPanel skuId={item.id} />
        </div>
      )}
    </div>
  );
}
