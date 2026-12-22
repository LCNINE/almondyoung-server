import { readMoney, readPastedPrices, readPrice, ZERO_HINT } from './money';

describe('readMoney', () => {
  it.each([
    ['1,800', { ok: true, value: 1800 }],
    [' 0 ', { ok: true, value: 0 }],
    ['', { ok: true, value: null }],
    ['12.50', { ok: false }],
    ['-100', { ok: false }],
    ['1e3', { ok: false }],
    ['1800원', { ok: false }],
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
  });
});

describe('readPastedPrices', () => {
  it('두 열은 판매가와 멤버십가다', () => {
    expect(readPastedPrices('1,000\t900\r\n2000\t\r\n', 'price')).toEqual({
      ok: true,
      lines: [{ price: 1000, membershipPrice: 900 }, { price: 2000 }],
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
