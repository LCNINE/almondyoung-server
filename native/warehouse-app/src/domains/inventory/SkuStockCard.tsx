import { useState } from 'react';
import { Link } from '@tanstack/react-router';
import { Printer } from 'lucide-react';
import { useWarehouse } from '../../app/warehouse-context';
import { isStationDevice } from '../../app/station';
import { useWorkPermissions } from '../../core/operations/useWorkCapabilities';
import {
  errorMessage,
  STOCK_ADJUST_PERMISSION_MESSAGE,
} from '../../core/data/errorMessage';
import { Button } from '../../core/design/Button';
import { LoadFailure } from '../../core/design/LoadFailure';
import { SkuLabelPrintPanel } from '../labels/SkuLabelPrintPanel';
import {
  WaitingOrdersFailed,
  WaitingOrdersNote,
} from '../inbound/WaitingOrdersNote';
import { useWaitingOrders } from '../inbound/waitingOrders';
import { WarehousePicker } from '../warehouse/WarehousePicker';
import { SkuThumbnail } from './SkuInfoSheet';
import { StockHistoryPanel, stockStateLabel } from './StockHistoryPanel';
import {
  useSkuDetail,
  useSkuStockSummary,
  useSkuWarehouseStock,
  useSystemLocations,
} from './useSkuDetail';
import type { SkuSearchItem, SkuStockSummary, StockDetailRow } from './types';

type WarehouseStock = SkuStockSummary['warehouseStocks'][number];

export const SECONDARY_BUTTON =
  'border border-[#e4e4e7] bg-white text-[#27272a] hover:bg-[#eff6ff] hover:brightness-100';

const SMALL_BUTTON =
  'inline-flex items-center justify-center whitespace-nowrap rounded-lg border border-[#e4e4e7] bg-white px-2.5 py-[7px] text-xs font-semibold text-[#27272a] hover:bg-[#eff6ff] disabled:pointer-events-none disabled:opacity-40';

function hasStock(w: WarehouseStock) {
  return (
    w.realQuantity !== 0 ||
    w.reservedQuantity !== 0 ||
    w.availableQuantity !== 0
  );
}

function Stat({
  label,
  value,
  testId,
  accent,
}: {
  label: string;
  value: number | null;
  testId: string;
  accent?: boolean;
}) {
  return (
    <div className="rounded-lg bg-[#f5f6f8] px-2 py-2.5 text-center">
      <span className="block text-[11px] text-[#71717a]">{label}</span>
      <strong
        data-testid={testId}
        className={`mt-0.5 block text-xl font-bold tracking-[-0.6px] tabular-nums ${accent ? 'text-[#2563eb]' : 'text-[#18181b]'}`}
      >
        {value ?? '-'}
      </strong>
    </div>
  );
}

export function SkuStockCard({
  skuId,
  item,
  labelOpen,
  onToggleLabel,
}: {
  skuId: string;
  item?: SkuSearchItem;
  labelOpen: boolean;
  onToggleLabel: () => void;
}) {
  const { warehouseId, warehouseName, isSet } = useWarehouse();
  const detail = useSkuDetail(skuId);
  const summary = useSkuStockSummary(skuId);
  const warehouseStock = useSkuWarehouseStock(skuId, warehouseId);
  const waiting = useWaitingOrders(warehouseId, [skuId]);
  const permissions = useWorkPermissions();
  const systemLocations = useSystemLocations(warehouseId);
  const station = isStationDevice();
  const [historyOpen, setHistoryOpen] = useState(false);

  const permissionDenied =
    !permissions.isError && permissions.data?.stockAdjust === false;

  const sku = detail.data;
  const name = sku?.name ?? item?.name;
  const code = sku?.code ?? item?.code;
  const optionKey = sku ? sku.optionKey : item?.optionKey;
  const imageFileIds = sku?.imageFileIds ?? item?.imageFileIds;

  // quantity 0 행은 현장에 의미가 없다 — 백엔드는 행 집합을 줄이지 않으므로 여기서 거른다.
  const rows: StockDetailRow[] = (warehouseStock.data?.details ?? []).filter(
    (d) => d.quantity !== 0
  );
  const inboundZoneIds = new Set(
    (systemLocations.data?.items ?? [])
      .filter((location) => location.systemRole === 'inbound_default')
      .map((location) => location.id)
  );
  const waitingForSku = waiting.ready ? waiting.of(skuId) : null;
  const stockReady =
    isSet && warehouseStock.isSuccess && !warehouseStock.isFetching;
  const locationsReady =
    systemLocations.isSuccess && !systemLocations.isFetching;
  const hasPendingPutaway =
    stockReady &&
    locationsReady &&
    rows.some(
      (row) =>
        row.stockState === 'ON_HAND' &&
        row.quantity > 0 &&
        inboundZoneIds.has(row.locationId)
    );
  const locationNames = new Map<string, string>([
    ...(systemLocations.data?.items ?? []).map((l): [string, string] => [
      l.id,
      l.displayName || l.code,
    ]),
    ...(warehouseStock.data?.details ?? []).map((d): [string, string] => [
      d.locationId,
      d.locationName || d.locationCode,
    ]),
  ]);
  const locationKind = (row: StockDetailRow) => {
    const place = systemLocations.isSuccess
      ? inboundZoneIds.has(row.locationId)
        ? '적치 대기'
        : '보관 위치'
      : null;
    const state =
      row.stockState === 'ON_HAND' ? null : stockStateLabel(row.stockState);

    return [place, state].filter((part) => part !== null).join(' · ');
  };

  // 상단 숫자는 고른 창고 기준이다. 창고별 값과 합계를 한 응답에서 읽어 서로 어긋나지 않게 한다.
  const stocks = summary.data?.warehouseStocks ?? [];
  const here = stocks.find((w) => w.warehouseId === warehouseId);
  const others = stocks.filter(
    (w) => w.warehouseId !== warehouseId && hasStock(w)
  );
  const headline = summary.data
    ? isSet
      ? {
          title: `${here?.warehouseName ?? warehouseName ?? '선택한 창고'} 재고`,
          real: here?.realQuantity ?? 0,
          reserved: here?.reservedQuantity ?? 0,
          available: here?.availableQuantity ?? 0,
        }
      : {
          title: '전체 창고 합계',
          real: summary.data.totalRealQuantity,
          reserved: summary.data.totalReservedQuantity,
          available: summary.data.totalAvailableQuantity,
        }
    : null;

  const pendingPutaway = rows
    .filter(
      (row) =>
        row.stockState === 'ON_HAND' && inboundZoneIds.has(row.locationId)
    )
    .reduce((sum, row) => sum + row.quantity, 0);
  const rowsTotal = rows.reduce((sum, row) => sum + row.quantity, 0);
  const locationCount = new Set(rows.map((row) => row.locationId)).size;
  const box = station
    ? 'min-w-0 rounded-2xl border border-[#e3e6ea] bg-white'
    : 'min-w-0 border-b border-[#e4e4e7] last:border-b-0';

  return (
    <aside
      aria-label="상품 재고"
      className={
        station
          ? 'grid min-w-0 items-start gap-4 min-[1100px]:grid-cols-[1.1fr_1fr]'
          : 'flex min-w-0 flex-col overflow-hidden rounded-xl border border-[#e4e4e7] bg-white'
      }
    >
      {detail.isError ? (
        <p
          role="alert"
          className="col-span-full rounded-xl border border-[#f3d2cf] bg-[#fdf3f2] px-[22px] py-4 text-sm text-[#aa4037]"
        >
          {errorMessage(detail.error)}
        </p>
      ) : null}

      <section className={`${box} p-[22px] max-[900px]:p-[18px]`}>
        <div className="flex items-start gap-4">
          <SkuThumbnail
            fileIds={imageFileIds}
            className={
              station
                ? 'h-[140px] w-[130px] shrink-0 rounded-xl'
                : 'h-[72px] w-[72px] shrink-0 rounded-xl'
            }
          />
          <div className="min-w-0 flex-1">
            {code ? (
              <p className="inline-block rounded-md bg-[#eef2ff] px-2 py-0.5 font-mono text-[11px] font-semibold text-[#4f5fbf]">
                {code}
              </p>
            ) : null}
            {name ? (
              <h2
                className={`mt-1.5 leading-snug font-bold tracking-[-0.6px] text-[#18181b] ${station ? 'text-xl' : 'text-[17px]'}`}
              >
                {name}
              </h2>
            ) : null}
            {optionKey ? (
              <p className="mt-1 text-xs text-[#71717a]">{optionKey}</p>
            ) : null}
          </div>
        </div>

        {headline && summary.data ? (
          <section className="mt-[18px]">
            <h3 className="text-xs font-semibold text-[#71717a]">
              {headline.title}
            </h3>
            <div className="mt-2 grid auto-cols-fr grid-flow-col gap-1.5">
              <Stat label="현재고" value={headline.real} testId="stock-real" />
              <Stat
                label="출고 예약"
                value={headline.reserved}
                testId="stock-reserved"
              />
              <Stat
                label="가용"
                value={headline.available}
                testId="stock-available"
                accent
              />
              {systemLocations.isSuccess ? (
                <Stat
                  label="적치 대기"
                  value={warehouseStock.isSuccess ? pendingPutaway : null}
                  testId="stock-pending"
                />
              ) : null}
            </div>
            {isSet ? (
              others.length === 0 ? (
                <p className="mt-3 text-xs text-[#71717a]">
                  다른 창고에는 재고가 없어요.
                </p>
              ) : (
                <section
                  aria-label="다른 창고"
                  className="mt-3 space-y-1 rounded-lg border border-[#e4e4e7] bg-[#fafafa] p-3 text-left text-sm"
                >
                  <h4 className="text-xs font-semibold text-[#71717a]">
                    다른 창고
                  </h4>
                  <ul className="space-y-1">
                    {others.map((w) => (
                      <li
                        key={w.warehouseId}
                        className="flex flex-wrap items-center justify-between gap-x-2"
                      >
                        <span className="text-[#27272a]">
                          {w.warehouseName}
                        </span>
                        <span className="text-[#52525b] tabular-nums">
                          {`실재고 ${w.realQuantity} · 예약 ${w.reservedQuantity} · 가용 ${w.availableQuantity}`}
                        </span>
                      </li>
                    ))}
                  </ul>
                  <p className="border-t border-[#e4e4e7] pt-1 text-xs text-[#71717a] tabular-nums">
                    {`전체 창고 합계 실재고 ${summary.data.totalRealQuantity} · 예약 ${summary.data.totalReservedQuantity} · 가용 ${summary.data.totalAvailableQuantity}`}
                  </p>
                </section>
              )
            ) : null}
          </section>
        ) : null}

        {permissionDenied && (
          <p role="alert" className="mt-3 text-sm text-[#aa4037]">
            {STOCK_ADJUST_PERMISSION_MESSAGE}
          </p>
        )}

        {station || isSet ? (
          <div className="mt-[18px] grid grid-cols-3 gap-2">
            {isSet ? (
              <Link
                disabled={permissionDenied}
                to="/inventory/$sku/adjust"
                params={{ sku: skuId }}
                className="flex"
              >
                <Button
                  disabled={permissionDenied}
                  className={`w-full ${SECONDARY_BUTTON}`}
                >
                  재고 조정
                </Button>
              </Link>
            ) : null}
            {isSet ? (
              <Link
                to="/movement"
                className={`inline-flex items-center justify-center rounded-lg px-3 py-2.5 text-sm font-semibold ${SECONDARY_BUTTON}`}
              >
                재고 이동
              </Link>
            ) : null}
            {station ? (
              <Button
                type="button"
                aria-expanded={labelOpen}
                className="gap-2"
                disabled={!sku}
                onClick={onToggleLabel}
              >
                <Printer className="h-5 w-5" aria-hidden />
                SKU 라벨
              </Button>
            ) : null}
          </div>
        ) : null}

        {station && labelOpen && sku ? (
          <div className="mt-4 border-t border-[#e4e4e7] pt-4">
            <SkuLabelPrintPanel skuId={skuId} />
          </div>
        ) : null}
      </section>

      <section
        className={`${box} px-[22px] py-5 max-[900px]:px-5 max-[900px]:py-3.5`}
      >
        <div className="mb-[9px] flex items-baseline justify-between gap-2">
          <h3 className="text-[15px] font-bold text-[#18181b]">위치별 재고</h3>
          {isSet && warehouseStock.isSuccess && rows.length > 0 ? (
            <small className="text-xs text-[#71717a] tabular-nums">
              {`${locationCount}개 위치 · 합계 ${rowsTotal}개`}
            </small>
          ) : null}
        </div>

        {isSet && systemLocations.isError ? (
          <LoadFailure
            className="mb-2 text-xs"
            message="적치 대기 위치를 확인하지 못했어요."
            error={systemLocations.error}
            retrying={systemLocations.isFetching}
            onRetry={() => void systemLocations.refetch()}
          />
        ) : null}

        {!isSet ? (
          <div className="space-y-3 rounded-xl border border-dashed border-[#e4e4e7] bg-[#fafafa] p-4">
            <p className="text-sm text-[#52525b]">
              창고를 먼저 선택하면 위치별 재고를 볼 수 있어요.
            </p>
            <WarehousePicker />
          </div>
        ) : warehouseStock.isError ? (
          <p role="alert" className="text-sm text-[#aa4037]">
            {errorMessage(warehouseStock.error)}
          </p>
        ) : warehouseStock.isLoading ? (
          <p className="text-sm text-[#71717a]">불러오는 중…</p>
        ) : rows.length === 0 ? (
          <p className="text-sm text-[#71717a]">이 창고에는 재고가 없어요.</p>
        ) : (
          <ul className="divide-y divide-[#f1f2f4]">
            {rows.map((row) => (
              <li
                key={`${row.locationId}-${row.stockState}`}
                className="flex items-center gap-3 py-3 text-[13px]"
              >
                <span className="min-w-0 flex-1">
                  <strong className="block font-semibold text-[#18181b]">
                    {row.locationName || row.locationCode}
                  </strong>
                  {locationKind(row) ? (
                    <small className="mt-1 block text-xs text-[#71717a]">
                      {locationKind(row)}
                    </small>
                  ) : null}
                </span>
                <strong className="text-[15px] font-bold text-[#4f6bed] tabular-nums">{`${row.quantity}개`}</strong>
                <Link
                  disabled={permissionDenied}
                  to="/inventory/$sku/adjust"
                  params={{ sku: skuId }}
                  search={{ locationId: row.locationId }}
                >
                  <Button disabled={permissionDenied} className={SMALL_BUTTON}>
                    조정
                  </Button>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </section>

      {isSet ? (
        <section
          aria-label="이 상품의 다음 작업"
          className={`${box} px-[22px] py-4 max-[900px]:px-5`}
        >
          <h3 className="mb-2 text-[15px] font-bold text-[#18181b]">
            이 상품을 기다리는 주문
          </h3>
          <WaitingOrdersFailed failed={waiting.failed} />
          {waiting.ready && waiting.unavailable ? (
            <p className="text-xs text-[#71717a]">
              기다리는 주문 조회를 사용할 수 없어요.
            </p>
          ) : null}
          {waitingForSku ? <WaitingOrdersNote waiting={waitingForSku} /> : null}
          {waiting.ready && !waiting.unavailable && !waitingForSku ? (
            <p className="text-xs text-[#71717a]">기다리는 주문이 없어요.</p>
          ) : null}
          {waiting.failed || (waiting.ready && waiting.unavailable) ? (
            <p className="mt-2 text-xs text-[#71717a]">
              아래 수불 이력 버튼을 열어 입고·이동 기록을 확인해 주세요.
            </p>
          ) : null}

          {hasPendingPutaway ? (
            <Link
              to="/putaway"
              search={{ skuId }}
              className="mt-2 inline-block text-sm font-semibold text-[#2563eb] underline"
            >
              입고 기본존 재고를 적치 대기에서 확인
            </Link>
          ) : null}
          {waitingForSku &&
          stockReady &&
          locationsReady &&
          !hasPendingPutaway ? (
            <p className="mt-2 text-xs text-[#71717a]">
              이 창고의 적치 대기 재고를 확인할 수 없어요. 입고·재고 기록을
              확인해 주세요.
            </p>
          ) : null}
        </section>
      ) : null}

      {isSet ? (
        <section className={`${box} px-[22px] py-4 max-[900px]:px-5`}>
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-[15px] font-bold text-[#18181b]">최근 변동</h3>
            <Button
              type="button"
              aria-expanded={historyOpen}
              className={SMALL_BUTTON}
              onClick={() => setHistoryOpen((open) => !open)}
            >
              수불 이력
            </Button>
          </div>
          {historyOpen && warehouseId ? (
            <div className="mt-3">
              <StockHistoryPanel
                skuId={skuId}
                warehouseId={warehouseId}
                locationNames={locationNames}
              />
            </div>
          ) : null}
        </section>
      ) : null}
    </aside>
  );
}
