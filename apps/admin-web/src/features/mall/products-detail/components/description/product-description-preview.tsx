'use client';

import type { DescriptionLayout } from '@/lib/services/products/products-detail.types';
import { ProductDescriptionLayout } from './product-description-layout';
import { ProductDescriptionMarkdown } from './product-description-markdown';
import { ProductInfoDetails } from './product-info-details';
import type { ProductInfoDraft } from './product-info-fill';

const VIEWS = [
  { value: 'photo', label: '사진 중심' },
  { value: null, label: '지금' },
] as const;

export function ProductDescriptionPreview({
  value,
  layout,
  onLayoutChange,
  primaryImageFileId,
  info,
}: {
  value: string;
  layout: DescriptionLayout;
  /** 없으면 고르는 버튼 없이 저장된 모양만 보여 준다. */
  onLayoutChange?: (layout: DescriptionLayout) => void;
  primaryImageFileId: string | null;
  info: ProductInfoDraft;
}) {
  return (
    <div className="flex flex-col gap-3">
      {onLayoutChange ? (
        <div
          role="group"
          aria-label="상세설명 모양"
          className="flex self-center overflow-hidden rounded-md border"
        >
          {VIEWS.map((option) => (
            <button
              key={option.label}
              type="button"
              aria-pressed={layout === option.value}
              onClick={() => onLayoutChange(option.value)}
              className="min-h-8 bg-background px-3 text-sm aria-pressed:bg-zinc-700 aria-pressed:font-semibold aria-pressed:text-white"
            >
              {option.label}
            </button>
          ))}
        </div>
      ) : null}
      <div className="mx-auto w-full max-w-[390px] bg-white [--muted:#f7f8f9] [--yellow-30:#ffa500]">
        {layout === 'photo' ? (
          <>
            <ProductInfoDetails info={info} />
            <ProductDescriptionLayout
              value={value}
              primaryImageFileId={primaryImageFileId}
            />
          </>
        ) : (
          <ProductDescriptionMarkdown value={value} />
        )}
      </div>
    </div>
  );
}
