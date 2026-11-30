import type { LabelSpec } from './label-model';
import { SvgRasterizer } from './svg-rasterizer';
import { encodeLabelImages, encodeLabelPages, encodeLabelRuns } from './label-document';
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
