import { describe, expect, it } from 'vitest';
import { group, sku } from './__fixtures__/renderStock';
import { csvFileName, CSV_HEADER, stockCsv } from './stockCsv';

describe('stockCsv', () => {
  it('BOM 과 머리줄로 시작하고 따옴표·쉼표가 든 칸을 감싸며 코드는 글자로 남긴다', () => {
    const text = stockCsv([
      {
        group: group({ groupName: '펜슬, "화이트"', groupCode: 'P-1' }),
        sku: sku({
          skuName: '화이트',
          barcodes: ['8801', '8802'],
          safetyStock: null,
          shelfPosition: null,
        }),
      },
    ]);

    expect(text.startsWith(`\uFEFF${CSV_HEADER.join(',')}\r\n`)).toBe(true);
    expect(text).toContain('"펜슬, ""화이트"""');
    expect(text).toContain('="8801/8802"');
    expect(text.split('\r\n')[1]).toBe(
      '"펜슬, ""화이트""",화이트,="P-1",,3,,0,="8801/8802"'
    );
  });

  it('빈 바코드와 없는 상품코드는 빈 칸이다', () => {
    const text = stockCsv([
      { group: group({ groupCode: null }), sku: sku({ barcodes: [] }) },
    ]);

    expect(text.split('\r\n')[1]).toBe(
      '프로 엣지 반영구 디자인 펜슬,화이트,,C-03-11,3,1,0,'
    );
  });
});

describe('csvFileName', () => {
  it('창고명과 로컬 시각으로 이름을 짓는다', () => {
    expect(csvFileName('부천', new Date(2026, 11, 21, 9, 5))).toBe(
      '재고현황_부천_20261221-0905.csv'
    );
  });
});
