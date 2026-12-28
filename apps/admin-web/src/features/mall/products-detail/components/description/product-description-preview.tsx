'use client';

import { useState } from 'react';
import { ProductDescriptionLayout } from './product-description-layout';
import { ProductDescriptionMarkdown } from './product-description-markdown';
import { ProductInfoDetails } from './product-info-details';
import type { ProductInfoDraft } from './product-info-fill';

const VIEWS = [
  { value: 'photo', label: '사진 중심' },
  { value: 'current', label: '지금' },
] as const;

type View = (typeof VIEWS)[number]['value'];

export function ProductDescriptionPreview({
  value,
  primaryImageFileId,
  info,
}: {
  value: string;
  primaryImageFileId: string | null;
  info: ProductInfoDraft;
}) {
  const [view, setView] = useState<View>('current');

  return (
    <div className="flex flex-col gap-3">
      <div
        role="group"
        aria-label="미리보기 모양"
        className="flex self-center overflow-hidden rounded-md border"
      >
        {VIEWS.map((option) => (
          <button
            key={option.value}
            type="button"
            aria-pressed={view === option.value}
            onClick={() => setView(option.value)}
            className="min-h-8 bg-background px-3 text-sm aria-pressed:bg-zinc-700 aria-pressed:font-semibold aria-pressed:text-white"
          >
            {option.label}
          </button>
        ))}
      </div>
      <div className="mx-auto w-full max-w-[390px] bg-white [--muted:#f7f8f9] [--yellow-30:#ffa500]">
        {view === 'photo' ? (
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
