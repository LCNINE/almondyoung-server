import { Warehouse as WarehouseIcon, Check } from 'lucide-react';
import { useWarehouse } from '../../app/warehouse-context';
import { errorMessage } from '../../core/data/errorMessage';
import { cn } from '../../core/design/cn';
import { useWarehouses } from './useWarehouses';

/** 창고 선택 목록. /settings 와 "창고 미설정" 인라인 카드가 공유한다. */
export function WarehousePicker({ onPicked }: { onPicked?: () => void }) {
  const { warehouseId, setWarehouse } = useWarehouse();
  const { data, isLoading, isError, error } = useWarehouses();

  if (isError) {
    return (
      <p role="alert" className="text-sm text-red-600">
        {errorMessage(error)}
      </p>
    );
  }
  if (isLoading) return <p className="text-sm text-gray-500">불러오는 중…</p>;

  const warehouses = data ?? [];
  if (warehouses.length === 0) {
    return <p className="text-sm text-gray-500">등록된 창고가 없어요.</p>;
  }

  return (
    <ul className="space-y-2.5">
      {warehouses.map((w) => {
        const active = w.id === warehouseId;

        return (
          <li key={w.id}>
            <button
              type="button"
              aria-pressed={active}
              onClick={() => {
                setWarehouse({ id: w.id, name: w.name });
                onPicked?.();
              }}
              className={cn(
                'flex w-full items-center gap-3.5 rounded-xl p-4 text-left text-[#18181b]',
                active
                  ? 'border-2 border-[#18181b] bg-white'
                  : 'border border-[#e3e6ea] bg-white'
              )}
            >
              <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-[10px] bg-[#f1f5f9]">
                <WarehouseIcon
                  className="h-[22px] w-[22px] text-[#475569]"
                  strokeWidth={2}
                  aria-hidden
                />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block text-base font-bold">{w.name}</span>
                {w.location ? (
                  <span className="mt-[3px] block text-[13px] text-[#71717a]">
                    {w.location}
                  </span>
                ) : null}
              </span>
              {active ? (
                <span className="flex h-[26px] w-[26px] items-center justify-center rounded-full bg-[#18181b]">
                  <Check
                    className="h-4 w-4 text-white"
                    strokeWidth={3}
                    aria-hidden
                  />
                </span>
              ) : null}
            </button>
          </li>
        );
      })}
    </ul>
  );
}
