import type { StockHoldView } from '@/lib/types/dto/fulfillment';

export function StockHoldStatus({ hold }: { hold: StockHoldView | undefined }) {
  if (!hold?.excluded && !hold?.shipHold) return null;

  return (
    <div className="flex flex-wrap items-center gap-2 text-xs">
      {hold.excluded && (
        <span className="rounded bg-amber-50 px-2 py-1 text-amber-900">
          배정 제외
        </span>
      )}
      {hold.shipHold && (
        <span className="rounded bg-sky-50 px-2 py-1 text-sky-900">
          발송 보류
        </span>
      )}
    </div>
  );
}
