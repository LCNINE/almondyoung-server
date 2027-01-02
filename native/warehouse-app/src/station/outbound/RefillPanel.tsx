import { loadFailed } from '../../core/data/loadFailed';
import { LoadFailure } from '../../core/design/LoadFailure';
import { formatTrackingNo } from '../../domains/outbound/inspection';
import { usePendingRefills } from '../../domains/outbound/refills';
import { useScanEmit } from '../../core/hardware/scan/useScanner';
import { placeName } from './panels';

/**
 * 보충 대기(스펙 §7.3) — 결품을 다른 위치에서 채웠고 그 몫을 아직 안 집은 박스. 창고 단위 서버 조회라 어느 스테이션에서 봐도 같다.
 * 비었으면 그리지 않는다. 조회가 실패하면 빈 것처럼 숨기지 않고 알린다 — 이미 읽은 목록은 남긴다.
 * 이어 하기 = 새 송장 스캔 — 따로 누를 것이 없다.
 */
export function RefillPanel({ warehouseId }: { warehouseId: string }) {
  const refills = usePendingRefills(warehouseId);
  const boxes = refills.data ?? [];
  const failed = loadFailed(refills);
  const emit = useScanEmit();
  if (boxes.length === 0 && !failed) return null;
  return (
    <section
      aria-label="보충 대기"
      className="flex shrink-0 flex-col gap-3 rounded-2xl bg-white p-[22px]"
    >
      <h3 className="text-base font-bold text-[#3f3f46]">
        모자란 상품 채우기
        {refills.data ? (
          <span className="ml-1.5 tabular-nums">{boxes.length}</span>
        ) : null}
      </h3>
      <p className="text-[15px] text-[#3f3f46]">
        모자란 상품을 다른 선반에서 가져왔어요. 상자를 누르거나 송장을 찍어 마저
        담으세요.
      </p>
      {failed ? (
        <LoadFailure
          className="text-[15px]"
          message="보충 대기를 불러오지 못했어요."
          error={refills.error}
          stale={boxes.length > 0}
          retrying={refills.isFetching}
          onRetry={() => void refills.refetch()}
        />
      ) : null}
      <ol className="flex flex-col gap-2">
        {boxes.map((box) => (
          <li key={box.shipmentId}>
            <button
              type="button"
              tabIndex={-1}
              disabled={!box.trackingNo}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() =>
                box.trackingNo &&
                emit({ code: box.trackingNo, source: 'hid', at: Date.now() })
              }
              className="flex w-full flex-col gap-1 rounded-[14px] border border-[#d4d4d8] px-4 py-3 text-left hover:border-[#18181b]"
            >
              <div className="flex items-baseline gap-2 text-[15px] text-[#3f3f46]">
                <span className="font-bold whitespace-nowrap text-[#18181b] tabular-nums">
                  {box.trackingNo ? formatTrackingNo(box.trackingNo) : '—'}
                </span>
                <span className="truncate">{box.recipientMasked}</span>
              </div>
              {box.items.map((item) => (
                <div
                  key={`${item.shipmentLineId}-${item.sourceLocationId}`}
                  className="flex items-baseline gap-2"
                >
                  <span className="shrink-0 font-black whitespace-nowrap text-[#1d4ed8] tabular-nums">
                    {placeName(item.locationCode)}
                  </span>
                  <span className="min-w-0 flex-1 truncate font-bold">
                    {item.skuName}
                  </span>
                  <span className="shrink-0 font-bold tabular-nums">{`${item.qty}개`}</span>
                </div>
              ))}
            </button>
          </li>
        ))}
      </ol>
    </section>
  );
}
