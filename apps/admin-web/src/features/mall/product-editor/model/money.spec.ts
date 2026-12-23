import {
  COMMA_HINT,
  ZERO_HINT,
  canTypeMoney,
  isUnfinishedMoney,
  readMoney,
  readPastedPrices,
  readPrice,
} from './money';

describe('readMoney', () => {
  it.each([
    ['1,800', { ok: true, value: 1800 }],
    [' 0 ', { ok: true, value: 0 }],
    ['', { ok: true, value: null }],
    ['12.50', { ok: false }],
    ['-100', { ok: false }],
    ['1e3', { ok: false }],
    ['1800원', { ok: true, value: 1800 }],
    ['14,000 원', { ok: true, value: 14000 }],
    ['\u20A912,000', { ok: true, value: 12000 }],
    [' \uFFE6 12,000 ', { ok: true, value: 12000 }],
    ['\u20A91,800원', { ok: false }],
    ['\u20A9\u20A91800', { ok: false }],
    ['1800원원', { ok: false }],
    ['1800\u20A9', { ok: false }],
    ['원1800', { ok: false }],
    ['\u20A9-100', { ok: false }],
    ['$100', { ok: false }],
    ['만원', { ok: false }],
    ['\u20A9', { ok: false }],
    ['원', { ok: false }],
    ['12,50', { ok: false }],
    ['1,,800', { ok: false }],
    ['1800,', { ok: false }],
    ['1,234,567', { ok: true, value: 1234567 }],
    ['9007199254740993', { ok: false }],
  ])('%s', (text, expected) => {
    expect(readMoney(text)).toEqual(expected);
  });
});

describe('readPrice', () => {
  it('0원은 받지 않고 이유를 준다', () => {
    expect(readPrice('0')).toEqual({ ok: false, reason: ZERO_HINT });
    expect(readPrice('')).toEqual({ ok: true, value: null });
    expect(readPrice('1,800')).toEqual({ ok: true, value: 1800 });
    expect(readPrice('\u20A90')).toEqual({ ok: false, reason: ZERO_HINT });
    expect(readPrice('12,50원')).toEqual({ ok: false, reason: COMMA_HINT });
  });
});

describe('쓰는 도중', () => {
  it.each([
    ['\u20A9', true, true],
    ['\u20A91,', true, true],
    ['\u20A91,800', true, false],
    ['1800ㅇ', true, true],
    ['1800우', true, true],
    ['1800워', true, true],
    ['1800원', true, false],
    ['1800 원', true, false],
    ['1800원1', false, false],
    ['\u20A91800원', false, false],
    ['원', false, false],
    ['1800개', false, false],
  ])('%s', (text, canType, isUnfinished) => {
    expect(canTypeMoney(text)).toBe(canType);
    expect(isUnfinishedMoney(text)).toBe(isUnfinished);
  });
});

describe('readPastedPrices', () => {
  it('두 열은 판매가와 멤버십가다', () => {
    expect(readPastedPrices('1,000\t900\r\n2000\t\r\n', 'price')).toEqual({
      ok: true,
      lines: [{ price: 1000, membershipPrice: 900 }, { price: 2000 }],
    });
  });

  it('원 표시가 붙은 엑셀 값을 받는다', () => {
    expect(
      readPastedPrices('\u20A912,000\t\uFFE610,000\n14000원\t', 'price')
    ).toEqual({
      ok: true,
      lines: [{ price: 12000, membershipPrice: 10000 }, { price: 14000 }],
    });
  });

  it('멤버십가 칸에서는 한 열만 받는다', () => {
    expect(readPastedPrices('900\n800', 'membershipPrice')).toEqual({
      ok: true,
      lines: [{ membershipPrice: 900 }, { membershipPrice: 800 }],
    });
    expect(readPastedPrices('900\t800', 'membershipPrice')).toEqual({
      ok: false,
      reason:
        '멤버십가 칸에는 한 열만 붙여넣을 수 있어요. 아무것도 넣지 않았어요.',
    });
  });

  it('가운데 빈 줄은 그 줄을 건너뛴다', () => {
    expect(readPastedPrices('1000\n\n3000\n', 'price')).toEqual({
      ok: true,
      lines: [{ price: 1000 }, {}, { price: 3000 }],
    });
  });

  it.each(['12.50', '-100'])('%s 가 있으면 전부 넣지 않는다', (bad) => {
    expect(readPastedPrices(`1000\n${bad}`, 'price')).toEqual({
      ok: false,
      reason: `${bad} 때문에 아무것도 넣지 않았어요. 1 이상의 정수만 넣어 주세요.`,
    });
  });

  it('0원이나 쉼표가 틀린 가격이 있으면 전부 넣지 않는다', () => {
    expect(readPastedPrices('1000\t0', 'price')).toEqual({
      ok: false,
      reason: `0 때문에 아무것도 넣지 않았어요. ${ZERO_HINT}`,
    });
    expect(readPastedPrices('1000\n12,50', 'price').ok).toBe(false);
  });
});
