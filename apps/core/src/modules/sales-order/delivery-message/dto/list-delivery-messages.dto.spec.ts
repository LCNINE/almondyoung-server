import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { ListDeliveryMessagesQueryDto } from './list-delivery-messages.dto';

const RANGE = { from: '2026-11-24', to: '2026-11-30' };
const dtoOf = (query: Record<string, unknown>) => plainToInstance(ListDeliveryMessagesQueryDto, query);
const errorsOf = (query: Record<string, unknown>) => validateSync(dtoOf(query)).map((error) => error.property);

describe('ListDeliveryMessagesQueryDto', () => {
  it('날짜 둘은 필수이고 있는 날짜여야 한다', () => {
    expect(errorsOf({})).toEqual(['from', 'to']);
    expect(errorsOf({ from: '2026-11-24T00:00:00Z', to: '2026-02-31' })).toEqual(['from', 'to']);
    expect(errorsOf(RANGE)).toEqual([]);
  });

  it('기본값은 전체 단계, 강조만, 50개', () => {
    expect(dtoOf(RANGE)).toMatchObject({
      stage: 'all',
      highlightedOnly: true,
      keywordType: 'all',
      limit: 50,
      offset: 0,
    });
  });

  it('쿼리 문자열을 불리언과 숫자로 바꾼다', () => {
    expect(dtoOf({ ...RANGE, highlightedOnly: 'false', limit: '100', offset: '50' })).toMatchObject({
      highlightedOnly: false,
      limit: 100,
      offset: 50,
    });
  });

  it.each([
    ['stage', 'shipped'],
    ['salesChannel', 'amazon'],
    ['highlightedOnly', 'yes'],
    ['keywordType', 'phone'],
    ['limit', '101'],
    ['limit', '0'],
    ['offset', '-1'],
  ])('%s=%s 는 거절한다', (key, value) => {
    expect(errorsOf({ ...RANGE, [key]: value })).toEqual([key]);
  });
});
