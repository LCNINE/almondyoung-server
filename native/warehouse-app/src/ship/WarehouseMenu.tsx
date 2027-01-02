import { Select } from '../core/design/Select';
import type { Warehouse } from '../domains/warehouse/types';

export function WarehouseMenu({
  current,
  currentName,
  warehouses,
  disabled,
  onPick,
}: {
  current: string;
  currentName: string;
  warehouses: Warehouse[];
  disabled: boolean;
  onPick(warehouse: Warehouse): void;
}) {
  return (
    <Select
      label="창고"
      size="lg"
      className="w-[150px]"
      value={current}
      placeholder={currentName}
      options={warehouses.map((w) => ({ value: w.id, name: w.name }))}
      disabled={disabled}
      title={disabled ? '검수 중에는 창고를 바꿀 수 없어요' : undefined}
      onChange={(id) => {
        const picked = warehouses.find((w) => w.id === id);
        if (picked) onPick(picked);
      }}
    />
  );
}
