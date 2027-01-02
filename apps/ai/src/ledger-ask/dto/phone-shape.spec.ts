import { hasPhoneShape } from './phone-shape';

/** 걸려야 하는 모양. 쌍둥이 스펙(apps/analytics/src/features/ledger-query/api/phone-shape.spec.ts)과 같은 목록이다. */
const PHONES = [
  '010-1234-5678 고객이 얼마 샀어?',
  '01012345678',
  '011 123 4567',
  '010.1234.5678 주문',
  '02-123-4567',
  '031-123-4567 매장',
  '070-1234-5678',
  '0507-1234-5678 안심번호',
  '+82 10-1234-5678',
  '+82-2-123-4567',
  '+821012345678',
];

/** 걸리면 안 되는 금액·건수·날짜. */
const NOT_PHONES = [
  '1000000원 이상 쓴 고객',
  '100만원 이상 쓴 고객 수',
  '2026-12-21 이후 주문',
  '최근 3개월',
  '90일 동안 안 산 고객',
  '010',
  '2026-01 매출',
  '2025-01-01부터 2025-12-31까지',
  '상위 300명',
];

describe('hasPhoneShape', () => {
  it.each(PHONES)('전화번호 모양이다: %s', (text) => {
    expect(hasPhoneShape(text)).toBe(true);
  });

  it.each(NOT_PHONES)('전화번호 모양이 아니다: %s', (text) => {
    expect(hasPhoneShape(text)).toBe(false);
  });
});
