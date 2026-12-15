import { cn } from '../../core/design/cn';
import type { InspectionRow } from '../../domains/outbound/inspection';
import { ItemPhoto } from './CurrentItem';
import { LocationCell } from './panels';

export function currentRowOf(
  rows: readonly InspectionRow[],
  lastLineId: string | null
): InspectionRow | null {
  return (
    rows.find((row) => row.shipmentLineId === lastLineId && !row.done) ??
    rows.find((row) => !row.done) ??
    null
  );
}

export function InspectLines({
  rows,
  total,
  lastLineId = null,
}: {
  rows: InspectionRow[];
  total: { scanned: number; ordered: number };
  lastLineId?: string | null;
}) {
  const current = currentRowOf(rows, lastLineId);

  return (
    <section className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border border-[#e4e4e7] bg-white">
      <div className="flex shrink-0 items-end justify-between gap-3 border-b border-[#e4e4e7] px-[22px] py-4">
        <h3 className="text-[15px] font-semibold text-[#3f3f46]">
          이 상자에 담을 상품
          <span className="ml-2 text-xs font-normal text-[#71717a]">
            찍은 수 / 담을 수
          </span>
        </h3>
        <div
          role="status"
          aria-label="진행"
          className="text-[40px] leading-none font-black tabular-nums text-[#18181b]"
        >
          {total.scanned}
          <span className="text-2xl font-normal text-[#a1a1aa]">
            {` / ${total.ordered}`}
          </span>
        </div>
      </div>
      <ol
        aria-label="이 상자에 담을 상품"
        className="min-h-0 flex-1 list-none overflow-auto"
      >
        {rows.map((row) => {
          const now = row === current;

          return (
            <li
              key={row.shipmentLineId}
              aria-current={now ? 'true' : undefined}
              className={cn(
                'flex items-center gap-4 border-b border-[#f0f0f1] px-[22px] py-3 last:border-b-0',
                now && 'rounded-lg border-[3px] border-[#1d4ed8]',
                row.done && 'text-[#a1a1aa]'
              )}
            >
              <ItemPhoto
                fileIds={row.imageFileIds}
                emptyTestId="line-photo-empty"
                className="h-[72px] w-[72px] flex-none rounded-lg"
              />
              <div className="min-w-0 flex-1">
                <div
                  className={cn(
                    'text-sm font-bold tabular-nums',
                    !row.done && 'text-[#1d4ed8]'
                  )}
                >
                  <LocationCell locations={row.locations} />
                </div>
                <strong className="block text-base leading-snug font-semibold">
                  {row.name}
                </strong>
                {row.barcode ? (
                  <div className="text-xs text-[#71717a] tabular-nums">
                    {row.barcode}
                  </div>
                ) : null}
              </div>
              {row.done ? (
                <span className="text-sm font-semibold whitespace-nowrap">
                  다 찍음
                </span>
              ) : null}
              <div className="text-2xl font-bold whitespace-nowrap tabular-nums">
                {row.scanned}
                <span className="text-base font-normal text-[#71717a]">
                  {` / ${row.ordered}`}
                </span>
              </div>
            </li>
          );
        })}
      </ol>
    </section>
  );
}
