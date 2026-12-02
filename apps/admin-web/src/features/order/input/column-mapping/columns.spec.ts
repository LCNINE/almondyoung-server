import {
  columnIndex,
  columnLetter,
  guessColumns,
  mappingOf,
  sampleOf,
} from './columns';

const required = {
  orderNo: 'A',
  recipientName: 'B',
  recipientPhone: 'C',
  postalCode: 'D',
  roadAddress: 'E',
  productName: 'F',
  quantity: 'G',
};

describe('주문서 열', () => {
  it('열 이름과 번호를 서로 바꾼다', () => {
    expect([0, 25, 26, 51, 701].map(columnLetter)).toEqual([
      'A',
      'Z',
      'AA',
      'AZ',
      'ZZ',
    ]);
    expect(['A', 'Z', 'AA', 'ZZ'].map(columnIndex)).toEqual([0, 25, 26, 701]);
  });

  it('아는 제목을 찾아 열을 채우고 모르는 제목은 비워 둔다', () => {
    expect(
      guessColumns([
        '번호',
        '주문 번호*',
        '받는 분',
        '수취인 연락처1',
        '우편번호',
        '배송지 주소',
        '상품명',
        '옵션정보',
        '주문수량',
        '구매자명',
      ])
    ).toEqual({
      orderNo: 'B',
      recipientName: 'C',
      recipientPhone: 'D',
      postalCode: 'E',
      roadAddress: 'F',
      productName: 'G',
      optionName: 'H',
      quantity: 'I',
      buyerName: 'J',
    });
  });

  it('주문자와 수령자의 연락처를 섞지 않는다', () => {
    expect(guessColumns(['주문자연락처', '연락처'])).toEqual({
      recipientPhone: 'B',
      buyerPhone: 'A',
    });
  });

  it('제목 줄 아래 첫 줄을 예시로 쓴다', () => {
    const row = (rowNo: number, cells: string[]) => ({
      rowNo,
      cells,
      copied: new Set<number>(),
      broken: new Set<number>(),
    });

    expect(
      sampleOf([row(1, ['안내']), row(3, ['주문번호']), row(5, ['A-1'])], 3)
    ).toEqual({ titles: ['주문번호'], values: ['A-1'] });
  });

  it('필수 열이 있어야 저장하고 비운 열은 보내지 않는다', () => {
    expect(mappingOf(1, { ...required, quantity: '' })).toBeNull();
    expect(mappingOf(1, { ...required, amount: '' })).toEqual({
      headerRow: 1,
      columns: required,
    });
  });
});
