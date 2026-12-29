'use client';

import { FormLine } from '../form-line';
import { CONTROL, TOOL_BUTTON } from '../screen-styles';

export type WarehouseChoice = {
  status: 'loading' | 'failed' | 'ready';
  options: ReadonlyArray<{ id: string; name: string }>;
  picked: { id: string; name: string } | null;
  required: boolean;
  retry: () => void;
};

export function WarehouseLine({
  choice,
  disabled,
  onPick,
}: {
  choice: WarehouseChoice;
  disabled: boolean;
  onPick: (warehouseId: string) => void;
}) {
  const { status, options, picked, required, retry } = choice;

  if (status === 'ready' && options.length === 0 && !required) return null;

  return (
    <div className="border-t-2 border-t-[#066d9b]">
      <FormLine label="받는 창고">
        {status === 'loading' && '불러오는 중이에요'}
        {status === 'failed' && (
          <>
            <span role="alert" className="text-[#a94442]">
              받을 창고를 불러오지 못했어요
            </span>
            <button type="button" className={TOOL_BUTTON} onClick={retry}>
              창고 다시 불러오기
            </button>
          </>
        )}
        {status === 'ready' && options.length === 0 && (
          <span role="alert" className="text-[#a94442]">
            배송을 확인하거나 반품 목적지를 먼저 정해 주세요
          </span>
        )}
        {options.length === 1 && options[0].name}
        {options.length > 1 && (
          <select
            aria-label="받는 창고"
            className={CONTROL}
            value={picked?.id ?? ''}
            disabled={disabled}
            onChange={({ target }) => onPick(target.value)}
          >
            <option value="">창고 선택</option>
            {options.map(({ id, name }) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </select>
        )}
      </FormLine>
    </div>
  );
}
