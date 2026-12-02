'use client';

import type { LabelImage } from '@/lib/api/domains/inventory/labels.client';
import { labelPrintDocument } from './label-print-document';

/**
 * 라벨 문서를 숨은 iframe 에 싣고 브라우저 인쇄 창을 연다. 그림이 다 풀린 뒤에 연다 — 풀리기 전에 열면 빈 쪽이 나온다.
 * 인쇄 창을 연 것까지만 안다. 프린터에서 나왔는지는 브라우저가 알려 주지 않는다.
 */
export async function printLabelImages(images: readonly LabelImage[]): Promise<void> {
  const html = labelPrintDocument(images);
  const frame = document.createElement('iframe');
  frame.setAttribute('aria-hidden', 'true');
  frame.style.cssText = 'position:fixed;left:-10000px;top:0;width:0;height:0;border:0';
  const loaded = new Promise<void>((resolve) => frame.addEventListener('load', () => resolve(), { once: true }));
  frame.srcdoc = html;
  document.body.appendChild(frame);
  try {
    await loaded;
    const doc = frame.contentDocument;
    const win = frame.contentWindow;
    if (!doc || !win) throw new Error('인쇄 창을 열 수 없습니다.');
    await Promise.all(Array.from(doc.images, (img) => img.decode())).catch(() => {
      throw new Error('라벨 그림을 열지 못했어요. 미리보기를 다시 만든 뒤 인쇄해 주세요.');
    });
    // print() 는 인쇄 창이 닫힐 때까지 막는 브라우저와 바로 돌아오는 브라우저가 있다 — 닫힌 뒤(afterprint) 지운다.
    win.addEventListener('afterprint', () => frame.remove(), { once: true });
    win.focus();
    win.print();
  } catch (error) {
    frame.remove();
    throw error;
  }
  setTimeout(() => frame.remove(), 600_000);
}
