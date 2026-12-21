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

describe('stockCsv 수식 막기', () => {
  const line = (over: Parameters<typeof sku>[0], name: string) =>
    stockCsv([{ group: group({ groupName: name }), sku: sku(over) }]).split(
      '\r\n'
    )[1];

  it.each([
    ['=1+1', "'=1+1"],
    ['+1', "'+1"],
    ['-2', "'-2"],
    ['@x', "'@x"],
    ['=SUM(1,1)', `"'=SUM(1,1)"`],
    ['\t탭', "'\t탭"],
  ])('상품명 %j 는 글자로 남긴다', (name, cellText) => {
    expect(line({}, name).startsWith(`${cellText},`)).toBe(true);
  });

  it('옵션명과 위치도 막고 숫자 칸은 그대로 둔다', () => {
    const text = line(
      { skuName: '=HYPERLINK("x")', shelfPosition: '-A', currentQuantity: -3 },
      '펜슬'
    );

    expect(text).toBe(`펜슬,"'=HYPERLINK(""x"")",="P-1",'-A,-3,1,0,`);
  });

  it('쉼표·따옴표가 든 바코드도 수식 문자열로 남긴다', () => {
    const text = line({ barcodes: ['88,01', 'a"b'] }, '펜슬');

    expect(text.endsWith(',"=""88,01/a""""b"""')).toBe(true);
  });
});

describe('csvFileName', () => {
  it('창고명과 로컬 시각으로 이름을 짓는다', () => {
    expect(csvFileName('부천', new Date(2026, 11, 21, 9, 5))).toBe(
      '재고현황_부천_20261221-0905.csv'
    );
  });
});
