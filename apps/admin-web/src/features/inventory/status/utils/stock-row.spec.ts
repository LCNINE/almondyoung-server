import { sku } from './__fixtures__/stock';
import { dayText, incomingText, stockAmount } from './stock-row';

describe('incomingText', () => {
  it.each([
    [
      { incomingDate: '2026-12-28', incomingQuantity: 3000 },
      '입고예정 2026-12-28 · 3,000개',
    ],
    [
      {
        incomingDate: '2026-12-28',
        incomingQuantity: 3000,
        incomingApproximate: true,
      },
      '입고예정 약 2026-12-28 · 3,000개',
    ],
    [{ incomingQuantity: 300 }, '입고예정 날짜 미정 · 300개'],
    [{ incomingDate: '2026-12-28' }, '입고예정 2026-12-28'],
    [{}, null],
  ])('%j → %s', (over, text) => {
    expect(incomingText(sku(over))).toBe(text);
  });
});

it('재고금액은 재고 × 원가이고 원가가 없으면 비운다', () => {
  expect(stockAmount(sku({ onHandQuantity: 1500, unitCost: 320 }))).toBe(
    480000
  );
  expect(stockAmount(sku({ unitCost: null }))).toBeNull();
});

it('등록일자는 한국 날짜로 적는다', () => {
  expect(dayText('2026-03-11T15:30:00.000Z')).toBe('2026-03-12');
  expect(dayText('')).toBe('-');
});
