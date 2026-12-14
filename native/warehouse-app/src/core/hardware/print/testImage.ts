import { printModeOf, type PrinterSlot } from './labelPrinter';
import { renderTestLabel, renderTestLabel50x30 } from './zpl';

const WIDTH = 800;
const HEIGHT = 984;
const PIXELS = 62;
const ROW = WIDTH / 8;
const BORDER = 6;
const MODULE = 3;
// Code128 8801234 의 막대와 공백 폭(모듈). 막대부터 번갈아 온다.
const BARS = [
  2, 1, 1, 2, 3, 2, 4, 2, 1, 2, 1, 1, 2, 2, 2, 1, 2, 2, 3, 1, 2, 1, 3, 1, 1, 1,
  4, 1, 3, 1, 2, 2, 1, 2, 3, 1, 1, 1, 2, 3, 3, 1, 2, 3, 3, 1, 1, 1, 2,
];

let cached: string | null = null;

/** 드라이버 테스트 인쇄용 그림. 테두리는 잘림을, 바코드(8801234)는 막대가 뭉개지는지를 본다. */
export function renderTestImage(): string {
  if (cached !== null) return cached;

  const bytes = new Uint8Array(PIXELS + ROW * HEIGHT);
  const view = new DataView(bytes.buffer);
  bytes.set([0x42, 0x4d]);
  view.setUint32(2, bytes.length, true);
  view.setUint32(10, PIXELS, true);
  view.setUint32(14, 40, true);
  view.setInt32(18, WIDTH, true);
  view.setInt32(22, HEIGHT, true);
  view.setUint16(26, 1, true);
  view.setUint16(28, 1, true);
  view.setUint32(34, ROW * HEIGHT, true);
  view.setInt32(38, 8000, true);
  view.setInt32(42, 8000, true);
  view.setUint32(46, 2, true);
  view.setUint32(50, 2, true);
  view.setUint32(54, 0x00ffffff, true);

  const fill = (left: number, top: number, width: number, height: number) => {
    for (let y = top; y < top + height; y++) {
      for (let x = left; x < left + width; x++) {
        bytes[PIXELS + (HEIGHT - 1 - y) * ROW + (x >> 3)] |= 0x80 >> (x & 7);
      }
    }
  };

  fill(0, 0, WIDTH, BORDER);
  fill(0, HEIGHT - BORDER, WIDTH, BORDER);
  fill(0, 0, BORDER, HEIGHT);
  fill(WIDTH - BORDER, 0, BORDER, HEIGHT);

  const total = BARS.reduce((sum, n) => sum + n, 0) * MODULE;
  let x = Math.floor((WIDTH - total) / 2);
  BARS.forEach((n, i) => {
    if (i % 2 === 0) fill(x, 400, n * MODULE, 160);
    x += n * MODULE;
  });

  cached = btoa(Array.from(bytes, (b) => String.fromCharCode(b)).join(''));

  return cached;
}

export function testLabelFor(slot: PrinterSlot, target: string): string {
  if (printModeOf(target) === 'driver') return renderTestImage();

  return slot === 'label'
    ? renderTestLabel50x30()
    : renderTestLabel({ title: 'ALMOND WMS', barcode: '8801234' });
}
