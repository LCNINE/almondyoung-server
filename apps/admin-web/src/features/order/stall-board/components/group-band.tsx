'use client';

import { cn } from '@/lib/utils/ui';
import {
  BOARD_GROUPS,
  BOARD_STAGES,
  BoardStageKey,
  cardAlertText,
  defaultStageOf,
  groupOfStage,
  groupStages,
  groupTotals,
} from '@/lib/api/domains/orders/order-progress.shape';

export type BandCell = {
  key: BoardStageKey;
  open: number | null;
  stuck: number;
  gaveUp: number;
  oldestAt: string | null;
  hiddenReason?: string | null;
};

const fmt = (n: number) => n.toLocaleString('ko-KR');

export function GroupBand(props: {
  cells: BandCell[];
  selectedStage: BoardStageKey;
  onSelectStage: (stage: BoardStageKey) => void;
  notes?: Partial<Record<BoardStageKey, string>>;
}) {
  const byKey = new Map(props.cells.map((c) => [c.key, c]));
  const selectedGroup = groupOfStage(props.selectedStage);
  const selectedStages = groupStages(selectedGroup, props.cells);
  const stageName = (key: BoardStageKey) =>
    BOARD_STAGES.find((s) => s.key === key)?.name ?? key;

  return (
    <div className="flex flex-col gap-3">
      <div className="grid grid-cols-4 gap-3">
        {BOARD_GROUPS.map((g) => {
          const totals = groupTotals(g.key, props.cells);
          const picked = g.key === selectedGroup;
          const groupNotes = groupStages(g.key, props.cells)
            .map((k) => props.notes?.[k])
            .filter((n): n is string => Boolean(n));

          return (
            <button
              key={g.key}
              type="button"
              aria-pressed={picked}
              onClick={() =>
                props.onSelectStage(defaultStageOf(g.key, props.cells))
              }
              style={{
                backgroundColor: g.color,
                ...(picked && {
                  outline: '4px solid #0b1c34',
                  outlineOffset: '2px',
                }),
              }}
              className="flex min-w-0 flex-col items-center gap-2 cursor-pointer rounded-lg px-4 py-4 text-white focus-visible:ring-4 focus-visible:ring-[#1c84c6] focus-visible:ring-offset-8"
            >
              <span className="text-base font-bold">{g.name}</span>
              <span className="h-px w-full bg-white/30" />
              <span
                data-testid={`total-${g.key}`}
                className="text-4xl font-bold leading-tight tabular-nums"
              >
                {totals.open === null ? '—' : fmt(totals.open)}
              </span>
              <span className="text-sm tabular-nums">
                {cardAlertText(totals.stuck, totals.gaveUp) ||
                  (totals.open === null ? '갇힘 확인 전' : '갇힘 없음')}
              </span>
              {groupNotes.length > 0 && (
                <span className="text-xs">{groupNotes.join(' · ')}</span>
              )}
            </button>
          );
        })}
      </div>
      {selectedStages.length > 1 && (
        <div className="flex flex-wrap gap-2">
          {selectedStages.map((key) => {
            const cell = byKey.get(key);
            const hidden = (cell?.hiddenReason ?? null) !== null;
            const note = props.notes?.[key];
            const label = [
              stageName(key),
              hidden ? null : cell?.open == null ? '—' : fmt(cell.open),
              note,
            ]
              .filter(Boolean)
              .join(' ');

            return (
              <button
                key={key}
                type="button"
                aria-pressed={props.selectedStage === key}
                title={cell?.hiddenReason ?? undefined}
                onClick={() => props.onSelectStage(key)}
                className={cn(
                  'cursor-pointer rounded-md border px-3 py-1.5 text-sm',
                  props.selectedStage === key
                    ? 'border-[#1c84c6] bg-[#1c84c6] text-white'
                    : 'border-[#c4c4c4] bg-white'
                )}
              >
                {label}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
