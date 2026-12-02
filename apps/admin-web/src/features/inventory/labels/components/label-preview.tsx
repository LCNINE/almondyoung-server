'use client';

import type { LabelImage } from '@/lib/api/domains/inventory/labels.client';

/**
 * 화면에서 라벨 1mm 를 몇 px 로 보일지. 실제 인쇄 크기와는 무관하다. 그림(12 dot/mm)을 줄여 보이므로 부드럽게 줄인다 —
 * 픽셀 그대로(pixelated) 줄이면 가는 막대가 빠져 보여 미리보기가 실물과 달라진다.
 */
const PREVIEW_PX_PER_MM = 6;

/** core 가 그린 라벨 그림을 종류마다 하나씩, 장수와 함께 보인다. 인쇄될 그림 그대로다. */
export function LabelPreview({ images }: { images: readonly LabelImage[] }) {
  return (
    <ul className="flex flex-wrap gap-3">
      {images.map((image, i) => (
        <li key={i} className="flex flex-col items-center gap-1">
          {/* eslint-disable-next-line @next/next/no-img-element -- data URI 그림이라 next/image 최적화 대상이 아니다 */}
          <img
            src={`data:image/png;base64,${image.png}`}
            alt={`라벨 미리보기 ${i + 1}`}
            className="border bg-white"
            style={{
              width: image.widthMm * PREVIEW_PX_PER_MM,
              height: image.heightMm * PREVIEW_PX_PER_MM,
            }}
          />
          <span className="text-xs text-muted-foreground">{`× ${image.copies}장`}</span>
        </li>
      ))}
    </ul>
  );
}
