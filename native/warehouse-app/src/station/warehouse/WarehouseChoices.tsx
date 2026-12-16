import { useWarehouse } from '../../app/warehouse-context';
import { errorMessage } from '../../core/data/errorMessage';
import { cn } from '../../core/design/cn';
import type { Warehouse } from '../../domains/warehouse/types';
import { useWarehouses } from '../../domains/warehouse/useWarehouses';
import type { WorkCounts } from '../work/workCounts';
import { useWorkCounts } from '../work/useWorkCounts';

type CountKey = 'outbound' | 'inbound' | 'putaway' | 'returns';

const WORK: readonly [
  CountKey,
  string,
  'putawayMore' | 'returnsMore' | null,
][] = [
  ['outbound', '출고', null],
  ['inbound', '입고', null],
  ['putaway', '적치', 'putawayMore'],
  ['returns', '반품', 'returnsMore'],
];

export function remainingText(counts: WorkCounts): string {
  const values = WORK.map(
    ([key, label, more]) =>
      [counts[key], label, more !== null && counts[more]] as const
  );
  if (values.some(([value]) => value === null)) return '불러오는 중…';

  const left = values.flatMap(([value, label, more]) =>
    value !== null && value > 0 ? [`${label} ${value}${more ? '+' : ''}`] : []
  );

  return left.length > 0 ? left.join(' · ') : '남은 일 없음';
}

function Choice({
  warehouse,
  last,
  onPick,
}: {
  warehouse: Warehouse;
  last: boolean;
  onPick(): void;
}) {
  const counts = useWorkCounts(warehouse.id, { attention: false });
  const sub = [last && '지난번에 쓴 창고', remainingText(counts)]
    .filter(Boolean)
    .join(' · ');

  return (
    <li>
      <button
        type="button"
        aria-pressed={last}
        onClick={onPick}
        className={cn(
          'flex w-full flex-col gap-1 rounded-2xl bg-white px-6 py-[22px] text-left',
          last ? 'border-[3px] border-[#1d4ed8]' : 'border border-[#d4d4d8]'
        )}
      >
        <span className="text-2xl font-black text-[#18181b]">
          {warehouse.name}
        </span>
        <span className="text-[15px] text-[#3f3f46]">{sub}</span>
      </button>
    </li>
  );
}

export function WarehouseChoices({ onPicked }: { onPicked?: () => void }) {
  const { warehouseId, setWarehouse } = useWarehouse();
  const { data, isLoading, isError, error } = useWarehouses();

  if (isError)
    return (
      <p role="alert" className="text-[15px] font-bold text-[#b91c1c]">
        {errorMessage(error)}
      </p>
    );

  if (isLoading)
    return <p className="text-[15px] text-[#3f3f46]">불러오는 중…</p>;

  const warehouses = data ?? [];
  if (warehouses.length === 0)
    return <p className="text-[15px] text-[#3f3f46]">등록된 창고가 없어요</p>;

  return (
    <ul aria-label="창고" className="flex flex-col gap-4">
      {warehouses.map((w) => (
        <Choice
          key={w.id}
          warehouse={w}
          last={w.id === warehouseId}
          onPick={() => {
            setWarehouse({ id: w.id, name: w.name });
            onPicked?.();
          }}
        />
      ))}
    </ul>
  );
}
