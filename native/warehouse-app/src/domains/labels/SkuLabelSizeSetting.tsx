import { useState } from 'react';
import {
  localStoragePrefs,
  type DevicePrefs,
} from '../../core/data/devicePrefs';
import { cn } from '../../core/design/cn';
import type { SkuLabelSize } from './labelApi';
import {
  readSkuLabelSize,
  SKU_LABEL_SIZE_KEY,
  SKU_LABEL_SIZES,
} from './usePrintLabels';

export function SkuLabelSizeSetting({
  prefs = localStoragePrefs,
}: {
  prefs?: DevicePrefs;
}) {
  const [size, setSize] = useState<SkuLabelSize>(() => readSkuLabelSize(prefs));

  const pick = (next: SkuLabelSize) => {
    prefs.set(SKU_LABEL_SIZE_KEY, next);
    setSize(next);
  };

  return (
    <div className="flex flex-wrap items-center gap-[18px]">
      <span className="text-[13px] font-semibold text-[#27272a]">
        상품 라벨 크기
      </span>
      <div role="group" aria-label="상품 라벨 크기" className="flex gap-2">
        {SKU_LABEL_SIZES.map((option) => (
          <button
            key={option.value}
            type="button"
            aria-pressed={size === option.value}
            onClick={() => pick(option.value)}
            className={cn(
              'rounded-lg border px-4 py-1.5 text-sm font-semibold',
              size === option.value
                ? 'border-[#1d4ed8] bg-[#1d4ed8] text-white'
                : 'border-[#d4d4d8] bg-white text-[#3f3f46]'
            )}
          >
            {option.text}
          </button>
        ))}
      </div>
    </div>
  );
}
