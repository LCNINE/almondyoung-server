import * as XLSX from 'xlsx';
import { parseSellmateShipFile } from './parse-sellmate-ship-file';

const HEADER = [
  '주문번호',
  '송장번호',
  '배송일',
  '판매처명',
  '택배사',
  '판매처상품명',
  '수령자',
];

function workbook(rows: unknown[][]): ArrayBuffer {
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet(rows), '발송파일');

  return XLSX.write(book, { type: 'array', bookType: 'xlsx' });
}

describe('parseSellmateShipFile', () => {
  it('같은 송장의 상품 줄 3개를 한 줄로 묶는다', () => {
    const result = parseSellmateShipFile(
      workbook([
        HEADER,
        [
          '20261203-8038',
          '537995363942',
          '',
          '아몬드영',
          '한진택배',
          '속눈썹 영양제',
          '받는분',
        ],
        [
          '20261203-8038',
          '537995363942',
          '',
          '아몬드영',
          '한진택배',
          '펌글루',
          '받는분',
        ],
        [
          '20261203-8038',
          '537995363942',
          '',
          '아몬드영',
          '한진택배',
          '아이 패치',
          '받는분',
        ],
      ])
    );

    expect(result).toEqual({
      ok: true,
      rows: [
        {
          line: 2,
          orderNo: '20261203-8038',
          carrier: '한진택배',
          trackingNo: '537995363942',
        },
      ],
    });
  });

  describe('담긴 상품', () => {
    const header = [
      '주문번호',
      '송장번호',
      '택배사',
      '판매처상품명',
      '상품옵션',
      '상품옵션2',
      '상품옵션3',
      '수량',
      '수령자',
    ];
    const line = (name: string, options: string[], quantity: unknown) => [
      '20261203-8038',
      '1',
      '한진택배',
      name,
      ...options,
      quantity,
      '받는분',
    ];

    it('같은 송장의 상품명·옵션·수량만 모은다', () => {
      const result = parseSellmateShipFile(
        workbook([
          header,
          line('속눈썹', ['0.10', '10mm', ''], 2),
          line('펌글루', ['', '', ''], '1'),
        ])
      );

      expect(result.ok && result.rows).toEqual([
        {
          line: 2,
          orderNo: '20261203-8038',
          carrier: '한진택배',
          trackingNo: '1',
          items: [
            { productName: '속눈썹', option: '0.10 / 10mm', quantity: 2 },
            { productName: '펌글루', option: '', quantity: 1 },
          ],
        },
      ]);
    });

    it.each([
      ['수량이 비었다', '펌글루', ''],
      ['상품명이 비었다', '', 1],
    ])('한 줄이라도 못 읽으면 비운다 — %s', (_, name, quantity) => {
      const result = parseSellmateShipFile(
        workbook([
          header,
          line('속눈썹', ['', '', ''], 1),
          line(name, ['', '', ''], quantity),
        ])
      );

      expect(result.ok && result.rows[0].items).toBeUndefined();
    });
  });

  it('한 주문 송장 2개는 두 줄', () => {
    const result = parseSellmateShipFile(
      workbook([
        HEADER,
        [
          '20261203-8036',
          '537995363920',
          '',
          '아몬드영',
          '한진택배',
          'A',
          '받는분',
        ],
        [
          '20261203-8036',
          45731120061,
          '',
          '아몬드영',
          '로젠택배',
          'B',
          '받는분',
        ],
      ])
    );

    expect(
      result.ok && result.rows.map((r) => [r.line, r.carrier, r.trackingNo])
    ).toEqual([
      [2, '한진택배', '537995363920'],
      [3, '로젠택배', '45731120061'],
    ]);
  });

  it('열이 다르면 셀메이트 발송파일이 아닙니다', () => {
    expect(
      parseSellmateShipFile(
        workbook([
          ['상품명', '수량'],
          ['A', 1],
        ])
      )
    ).toEqual({
      ok: false,
      message: '셀메이트 발송파일이 아닙니다',
    });
  });

  it('엑셀이 아니면 셀메이트 발송파일이 아닙니다', () => {
    expect(
      parseSellmateShipFile(new TextEncoder().encode('hello').buffer)
    ).toEqual({
      ok: false,
      message: '셀메이트 발송파일이 아닙니다',
    });
  });

  it('xls 의 숫자 서식 송장번호도 값 그대로 읽는다', () => {
    const sheet = XLSX.utils.aoa_to_sheet([
      HEADER,
      [
        '20261203-8036',
        537995363920,
        '',
        '아몬드영',
        '한진택배',
        'A',
        '받는분',
      ],
    ]);
    sheet.B2.z = '0.00E+00';
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book, sheet, '발송파일');

    const result = parseSellmateShipFile(
      XLSX.write(book, { type: 'array', bookType: 'biff8' })
    );

    expect(result.ok && result.rows[0].trackingNo).toBe('537995363920');
  });
});
