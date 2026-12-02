import type { LabelImage } from '@/lib/api/domains/inventory/labels.client';

const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;

/** 찍을 장수의 합. */
export function totalCopies(images: readonly LabelImage[]): number {
  return images.reduce((sum, i) => sum + i.copies, 0);
}

/**
 * 라벨 그림을 브라우저 인쇄용 문서로 만든다(#1539). 쪽 하나가 라벨 한 장이고, 쪽 크기와 그림 크기를 라벨 mm 로
 * 맞춘다. 그림은 라벨 프린터 해상도로 그려져 있어 늘리지 않고(pixelated) 찍는다. 커팅·용지는 프린터 드라이버 설정이
 * 정한다 — 앱(ZPL)처럼 «장수 뒤 한 번 자르기»를 문서가 지시할 수는 없다.
 */
export function labelPrintDocument(images: readonly LabelImage[]): string {
  if (images.length === 0) throw new Error('찍을 라벨이 없습니다.');
  const [{ widthMm, heightMm }] = images;
  if (images.some((i) => i.widthMm !== widthMm || i.heightMm !== heightMm)) {
    throw new Error('한 번에 같은 크기의 라벨만 찍을 수 있습니다.');
  }
  const pages: string[] = [];
  for (const image of images) {
    if (!BASE64.test(image.png)) throw new Error('라벨 그림이 올바르지 않습니다.');
    const tag = `<img src="data:image/png;base64,${image.png}" alt="">`;
    for (let n = 0; n < image.copies; n++) pages.push(tag);
  }
  const size = `${widthMm}mm ${heightMm}mm`;
  return [
    '<!doctype html><html><head><meta charset="utf-8"><title>라벨</title><style>',
    `@page { size: ${size}; margin: 0; }`,
    'html, body { margin: 0; padding: 0; }',
    `img { display: block; width: ${widthMm}mm; height: ${heightMm}mm; image-rendering: pixelated; break-after: page; }`,
    'img:last-child { break-after: auto; }',
    '</style></head><body>',
    pages.join(''),
    '</body></html>',
  ].join('\n');
}
