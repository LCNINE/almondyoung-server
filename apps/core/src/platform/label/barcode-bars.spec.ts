import { barWidths, drawBarcode } from './barcode-bars';
import { planCode128 } from './code128';
import { barcodeWidthMm, createBitmap, getBit, mmToDots, type BarcodePlacement } from './label-model';

const ITF: BarcodePlacement = {
  kind: 'ITF',
  data: '12',
  xMm: 2,
  yMm: 1,
  heightMm: 2,
  moduleDots: 3,
  wideRatio: 2.5,
};
const sum = (widths: number[]) => widths.reduce((a, b) => a + b, 0);

describe('barWidths', () => {
  it('ITF 는 시작·자리쌍·끝을 막대와 공백 폭으로 낸다', () => {
    expect(barWidths(ITF)).toEqual([3, 3, 3, 3, 8, 3, 3, 8, 3, 3, 3, 3, 8, 8, 8, 3, 3]);
  });

  it('ITF 12자리 폭은 템플릿이 쓰는 폭과 같다', () => {
    const b = { ...ITF, data: '452716978431' };
    expect(sum(barWidths(b))).toBe(barcodeWidthMm(b) * 8);
  });

  it('CODE128_OPTIMAL 폭은 최적 부호화의 모듈 수와 같다', () => {
    const b: BarcodePlacement = { ...ITF, kind: 'CODE128_OPTIMAL', data: '11198120000', moduleDots: 2 };
    expect(sum(barWidths(b))).toBe((planCode128('11198120000')?.modules ?? 0) * 2);
  });

  it('CODE128 세 글자는 68모듈이다', () => {
    expect(sum(barWidths({ ...ITF, kind: 'CODE128', data: '150', moduleDots: 2 }))).toBe(136);
  });

  it.each<[string, Partial<BarcodePlacement>]>([
    ['ITF 홀수 자리', { data: '123' }],
    ['ITF 숫자 아님', { data: '1A' }],
    ['빈 CODE128', { kind: 'CODE128', data: '' }],
    ['CODE128 제어 문자', { kind: 'CODE128', data: '1^X' }],
    ['부호화할 수 없는 CODE128_OPTIMAL', { kind: 'CODE128_OPTIMAL', data: '한글' }],
  ])('%s 는 던진다', (_name, patch) => {
    expect(() => barWidths({ ...ITF, ...patch })).toThrow();
  });
});

describe('drawBarcode', () => {
  it('배치한 자리에만 막대를 그린다', () => {
    const bitmap = createBitmap(200, 40);
    drawBarcode(bitmap, ITF);
    const x = mmToDots(ITF.xMm);
    const row = (y: number) => Array.from({ length: 200 }, (_, i) => getBit(bitmap, i, y));

    expect(row(7).some(Boolean)).toBe(false);
    expect(row(24).some(Boolean)).toBe(false);
    expect(row(8).indexOf(true)).toBe(x);
    expect(row(8).lastIndexOf(true)).toBe(x + sum(barWidths(ITF)) - 1);
    expect(row(23)).toEqual(row(8));
    expect([0, 1, 2, 3, 4, 5, 6].map((i) => getBit(bitmap, x + i, 8))).toEqual([
      true,
      true,
      true,
      false,
      false,
      false,
      true,
    ]);
  });

  it.each([
    ['아래로 넘침', { yMm: 4 }],
    ['오른쪽으로 넘침', { xMm: 20 }],
    ['왼쪽 밖', { xMm: -1 }],
  ])('%s 이면 던진다', (_name, patch) => {
    expect(() => drawBarcode(createBitmap(200, 40), { ...ITF, ...patch })).toThrow(/outside/);
  });
});
