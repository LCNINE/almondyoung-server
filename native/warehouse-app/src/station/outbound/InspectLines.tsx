import type { InspectionRow } from '../../domains/outbound/inspection';
import { ItemPhoto } from './CurrentItem';
import { LocationCell } from './panels';
import {
  RowCount,
  WORK_LIST,
  WorkListHead,
  workRowClass,
} from '../ui/WorkList';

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
    <section className="flex min-h-0 flex-1 flex-col gap-3">
      <WorkListHead
        title="이 상자에 담을 상품 · 찍은 수 / 담을 수"
        done={total.scanned}
        total={total.ordered}
      />
      <ol aria-label="이 상자에 담을 상품" className={WORK_LIST}>
        {rows.map((row) => {
          const now = row === current;

          return (
            <li
              key={row.shipmentLineId}
              aria-current={now ? 'true' : undefined}
              className={workRowClass({ now, done: row.done })}
            >
              <ItemPhoto
                fileIds={row.imageFileIds}
                emptyTestId="line-photo-empty"
                className="h-[72px] w-[72px] flex-none rounded-xl"
              />
              <div className="min-w-[110px] text-[22px] font-black text-[#1d4ed8] tabular-nums">
                <LocationCell locations={row.locations} />
              </div>
              <div className="min-w-0 flex-1">
                <strong className="block text-xl font-bold">{row.name}</strong>
                {row.barcode ? (
                  <div className="text-sm text-[#3f3f46] tabular-nums">
                    {row.barcode}
                  </div>
                ) : null}
              </div>
              {row.done ? (
                <span className="text-[15px] font-bold whitespace-nowrap text-[#3f3f46]">
                  다 찍음
                </span>
              ) : null}
              <RowCount done={row.scanned} total={row.ordered} />
            </li>
          );
        })}
      </ol>
    </section>
  );
}
