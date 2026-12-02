import type { LabelSpec } from './label-model';
import { SvgRasterizer } from './svg-rasterizer';
import { inflateSync } from 'zlib';
import { encodeLabelImageRuns, encodeLabelImages, encodeLabelPages, encodeLabelRuns } from './label-document';
import { rotateClockwise } from './zpl-encoder';
import { encodeBmp } from './bmp-encoder';
import { mmToDots, type LabelRotation } from './label-model';
import { drawBarcode } from './barcode-bars';

const page = (w: number): LabelSpec => ({
  widthMm: w,
  heightMm: 10,
  rotation: 0,
  svg: `<svg xmlns="http://www.w3.org/2000/svg" width="${w}mm" height="10mm" viewBox="0 0 ${w} 10"></svg>`,
  barcodes: [],
});

describe('encodeLabelPages', () => {
  const rasterizer = new SvgRasterizer();

  it('쪽마다 ^XA…^XZ 하나를 순서대로 이어 붙인다', () => {
    const data = encodeLabelPages([page(10), page(20)], rasterizer, false);
    expect(data.match(/\^XA/g)).toHaveLength(2);
    expect(data.match(/\^XZ/g)).toHaveLength(2);
    expect(data.indexOf('^PW80')).toBeLessThan(data.indexOf('^PW160')); // 10mm·20mm = 80·160 dot
  });

  it('한 쪽이면 encodeZpl 한 번과 같다(^XA 하나)', () => {
    expect(encodeLabelPages([page(10)], rasterizer, true).match(/\^XA/g)).toHaveLength(1);
  });

  it('쪽이 없으면 던진다', () => {
    expect(() => encodeLabelPages([], rasterizer, false)).toThrow(/no pages/);
  });
});

describe('encodeLabelRuns', () => {
  const rasterizer = new SvgRasterizer();

  it('쪽마다 ^XA…^XZ 하나에 자기 장수를 ^PQ 로 싣는다', () => {
    const data = encodeLabelRuns(
      [
        { spec: page(10), copies: 2 },
        { spec: page(20), copies: 5 },
      ],
      rasterizer,
      false,
    );
    expect(data.match(/\^XA/g)).toHaveLength(2);
    expect(data.indexOf('^PQ2')).toBeLessThan(data.indexOf('^PQ5'));
  });

  it('빈 입력은 던지지 않고 빈 문자열', () => {
    expect(encodeLabelRuns([], rasterizer, false)).toBe('');
  });
});

describe('encodeLabelImages', () => {
  const rasterizer = new SvgRasterizer();
  const decode = (data: string) => data.split('\n').map((line) => Buffer.from(line, 'base64'));
  const waybill = (rotation: LabelRotation): LabelSpec => ({
    widthMm: 123,
    heightMm: 100,
    rotation,
    svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 123 100"><rect x="5" y="5" width="30" height="10"/></svg>',
    barcodes: [{ kind: 'ITF', data: '452716978431', xMm: 76, yMm: 80, heightMm: 12, moduleDots: 3, wideRatio: 2.5 }],
  });

  it('쪽마다 BMP 하나를 base64 한 줄로 싣는다', () => {
    const images = decode(encodeLabelImages([page(10), page(20)], rasterizer));
    expect(images.map((i) => i.readInt32LE(18))).toEqual([80, 160]);
  });

  it('바코드를 그린 뒤 프린터에 넣는 방향으로 돌린다', () => {
    const drawn = rasterizer.rasterize(waybill(0).svg, mmToDots(123));
    waybill(0).barcodes.forEach((b) => drawBarcode(drawn, b));
    const r90 = rotateClockwise(drawn);
    const r270 = rotateClockwise(rotateClockwise(r90));

    const [at90] = decode(encodeLabelImages([waybill(90)], rasterizer));
    const [at270] = decode(encodeLabelImages([waybill(270)], rasterizer));
    expect(at90.equals(encodeBmp(r90))).toBe(true);
    expect(at270.equals(encodeBmp(r270))).toBe(true);
    expect([at270.readInt32LE(18), at270.readInt32LE(22)]).toEqual([800, 984]);
  });

  it('쪽이 없으면 던진다', () => {
    expect(() => encodeLabelImages([], rasterizer)).toThrow(/no pages/);
  });

  it('프린터 인쇄폭보다 넓으면 던진다', () => {
    expect(() => encodeLabelImages([waybill(0)], rasterizer)).toThrow(/printer max/);
  });
});

describe('encodeLabelImageRuns', () => {
  const rasterizer = new SvgRasterizer();
  const sku: LabelSpec = {
    widthMm: 30,
    heightMm: 10,
    rotation: 0,
    svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 30 10"></svg>',
    barcodes: [{ kind: 'CODE128_OPTIMAL', data: '88012345678', xMm: 4, yMm: 0.6, heightMm: 5, moduleDots: 1 }],
  };

  /** 1비트 PNG 의 한 행을 검정 여부 배열로 푼다. */
  function row(pngBase64: string, y: number): boolean[] {
    const png = Buffer.from(pngBase64, 'base64');
    const width = png.readUInt32BE(16);
    let at = 8;
    const idat: Buffer[] = [];
    while (at < png.length) {
      const length = png.readUInt32BE(at);
      if (png.toString('ascii', at + 4, at + 8) === 'IDAT') idat.push(png.subarray(at + 8, at + 8 + length));
      at += 12 + length;
    }
    const raw = inflateSync(Buffer.concat(idat));
    const stride = Math.ceil(width / 8) + 1;
    return Array.from({ length: width }, (_, x) => (raw[y * stride + 1 + (x >> 3)] & (0x80 >> (x & 7))) === 0);
  }

  it('ZPL 과 같은 해상도·막대로 그린다 — 첫 막대가 ^FO 자리에서 ^BY × 2 dot 폭으로 시작한다', () => {
    const zpl = encodeLabelRuns([{ spec: sku, copies: 1 }], rasterizer, false, 12);
    const [, x, y, by] = /\^FO(\d+),(\d+)\^BY(\d+)/.exec(zpl)!.map(Number);
    const [image] = encodeLabelImageRuns([{ spec: sku, copies: 3 }], rasterizer, 12);
    expect(image).toMatchObject({ widthMm: 30, heightMm: 10, copies: 3 });

    const line = row(image.png, y + 1);
    expect(line).toHaveLength(360);
    expect(line.indexOf(true)).toBe(x);
    expect(line.indexOf(false, x) - x).toBe(2 * by);
  });

  it('회전한 라벨은 받지 않는다', () => {
    expect(() => encodeLabelImageRuns([{ spec: { ...sku, rotation: 90 }, copies: 1 }], rasterizer, 12)).toThrow(
      /rotation 0/,
    );
  });
});
