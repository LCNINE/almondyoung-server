'use client';

import type { LabelImage } from '@/lib/api/domains/inventory/labels.client';
import { labelPrintDocument } from './label-print-document';

export const PRINT_WINDOW_NOT_OPENED =
  '인쇄 창이 열리지 않았어요. 다시 인쇄해 주세요.';
export const PRINT_CANCELLED = '인쇄를 멈췄어요';
export const PRINT_WINDOW_WAIT_MS = 600_000;

export interface PrintLabelOptions {
  waitForAfterPrint?: boolean;
  waitMs?: number;
  /** 인쇄 창을 열기 바로 앞에서 묻는다. 참이면 창을 열지 않고 던진다. */
  isCancelled?: () => boolean;
}

/**
 * 라벨 문서를 숨은 iframe 에 싣고 브라우저 인쇄 창을 연다. 그림이 다 풀린 뒤에 연다 — 풀리기 전에 열면 빈 쪽이 나온다.
 * 기본은 인쇄 창을 연 것까지만 안다. 프린터에서 나왔는지는 브라우저가 알려 주지 않는다.
 * `waitForAfterPrint` 면 인쇄 창이 닫혀(afterprint) 끝나고, 정해진 시간 안에 닫히지 않거나 print() 가 실패하면 던진다.
 */
export async function printLabelImages(
  images: readonly LabelImage[],
  options: PrintLabelOptions = {}
): Promise<void> {
  const html = labelPrintDocument(images);
  const frame = document.createElement('iframe');
  frame.setAttribute('aria-hidden', 'true');
  frame.style.cssText =
    'position:fixed;left:-10000px;top:0;width:0;height:0;border:0';
  const loaded = new Promise<void>((resolve) =>
    frame.addEventListener('load', () => resolve(), { once: true })
  );
  frame.srcdoc = html;
  document.body.appendChild(frame);
  if (options.waitForAfterPrint) return printAndWait(frame, loaded, options);
  try {
    await loaded;
    const doc = frame.contentDocument;
    const win = frame.contentWindow;
    if (!doc || !win) throw new Error('인쇄 창을 열 수 없습니다.');
    await decodeImages(doc);

    if (options.isCancelled?.()) throw new Error(PRINT_CANCELLED);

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

function decodeImages(doc: Document): Promise<unknown> {
  return Promise.all(Array.from(doc.images, (img) => img.decode())).catch(
    () => {
      throw new Error(
        '라벨 그림을 열지 못했어요. 미리보기를 다시 만든 뒤 인쇄해 주세요.'
      );
    }
  );
}

async function printAndWait(
  frame: HTMLIFrameElement,
  loaded: Promise<void>,
  { waitMs = PRINT_WINDOW_WAIT_MS, isCancelled }: PrintLabelOptions
): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await loaded;
    const doc = frame.contentDocument;
    const win = frame.contentWindow;
    if (!doc || !win) throw new Error(PRINT_WINDOW_NOT_OPENED);
    await decodeImages(doc);

    if (isCancelled?.()) throw new Error(PRINT_CANCELLED);

    const closed = new Promise<void>((resolve, reject) => {
      timer = setTimeout(
        () => reject(new Error(PRINT_WINDOW_NOT_OPENED)),
        waitMs
      );
      win.addEventListener('afterprint', () => resolve(), { once: true });
    });
    win.focus();
    try {
      win.print();
    } catch {
      throw new Error(PRINT_WINDOW_NOT_OPENED);
    }
    await closed;
  } finally {
    clearTimeout(timer);
    frame.remove();
  }
}
