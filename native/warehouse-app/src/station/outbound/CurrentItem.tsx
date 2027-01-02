import { useState } from 'react';
import { cn } from '../../core/design/cn';
import { skuImageUrls } from '../../domains/inventory/SkuInfoSheet';
import type { InspectionRow } from '../../domains/outbound/inspection';
import { LocationCell } from './panels';

export function ItemPhoto({
  fileIds,
  className,
  emptyTestId,
}: {
  fileIds: readonly string[];
  className: string;
  emptyTestId: string;
}) {
  const [src] = skuImageUrls(fileIds);
  const [failed, setFailed] = useState<string | null>(null);

  if (!src || failed === src) {
    return (
      <div
        aria-hidden="true"
        data-testid={emptyTestId}
        className={cn(className, 'bg-[#f4f4f5]')}
      />
    );
  }

  return (
    <img
      src={src}
      alt=""
      onError={() => setFailed(src)}
      className={cn(className, 'object-cover')}
    />
  );
}

export function CurrentItem({ row }: { row: InspectionRow | null }) {
  return (
    <section
      aria-label="지금 찍을 상품"
      className="flex min-h-0 flex-1 flex-col gap-4 rounded-xl border border-[#e4e4e7] bg-white p-6"
    >
      {row ? (
        <>
          <ItemPhoto
            key={row.shipmentLineId}
            fileIds={row.imageFileIds}
            emptyTestId="current-photo-empty"
            className="aspect-square max-h-[320px] w-full min-h-0 rounded-xl"
          />
          <div className="text-[34px] leading-tight font-black text-[#1d4ed8] tabular-nums">
            <LocationCell locations={row.locations} />
          </div>
          <strong className="text-xl leading-snug font-bold break-keep text-[#18181b]">
            {row.name}
          </strong>
          <div className="text-lg font-semibold text-[#3f3f46]">
            {Math.max(0, row.ordered - row.scanned)}개만 찍으면 돼요
          </div>
        </>
      ) : (
        <div className="my-auto text-center text-2xl font-bold text-[#3f3f46]">
          모두 찍었어요
        </div>
      )}
    </section>
  );
}
