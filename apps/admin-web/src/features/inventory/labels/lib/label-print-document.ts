import type { LabelImage } from '@/lib/api/domains/inventory/labels.client';

const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;

/**
 * 인쇄 창을 연 뒤 작업자가 고를 다음 길. 브라우저는 출력·취소·용지 오류를 알려 주지 않으므로 화면이 대신 적는다.
 * 용지·배율은 인쇄 창에서 고친다. 일부만 나왔으면 나온 줄을 빼고 다시 찍는다. 그래도 안 되면 물류앱으로 찍는다.
 */
export const AFTER_PRINT_HINTS = [
  '라벨이 작게 나오거나 한 장이 여러 장에 걸치면, 인쇄 창에서 프린터를 라벨 프린터로·용지를 라벨 크기로·여백 없음·배율 기본(100%)으로 고른 뒤 다시 인쇄하세요.',
  '인쇄를 취소했으면 다시 인쇄를 누르세요. 중간에 멈췄으면 이미 나온 항목을 빼거나 장수를 줄여 미리보기를 다시 만든 뒤 인쇄하세요.',
  '그래도 안 되면 물류앱의 라벨 출력으로 찍으세요.',
] as const;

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
