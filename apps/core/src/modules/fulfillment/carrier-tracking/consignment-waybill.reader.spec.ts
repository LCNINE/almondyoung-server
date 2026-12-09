import { BadRequestError } from '@app/shared';
import {
  consignmentWaybillPageOf,
  MAX_PAGE_LIMIT,
  MAX_PAGE_OFFSET,
  MAX_PERIOD_DAYS,
} from './consignment-waybill.reader';

const DAY = 24 * 60 * 60 * 1000;
const from = new Date('2026-01-01T00:00:00Z');
const ok = { from, to: new Date(from.getTime() + DAY), limit: 20, offset: 0 };

describe('위탁 출고 송장 페이지 조건', () => {
  it('기간과 페이지가 상한 안이면 그대로 쓴다', () => {
    expect(consignmentWaybillPageOf(ok)).toEqual({ ...ok, needsCheck: false });
    expect(consignmentWaybillPageOf({ ...ok, needsCheck: true })).toEqual({ ...ok, needsCheck: true });
    expect(
      consignmentWaybillPageOf({
        ...ok,
        to: new Date(from.getTime() + MAX_PERIOD_DAYS * DAY),
        limit: MAX_PAGE_LIMIT,
        offset: MAX_PAGE_OFFSET,
      }),
    ).toMatchObject({ limit: MAX_PAGE_LIMIT, offset: MAX_PAGE_OFFSET });
  });

  it.each([
    ['끝이 시작보다 늦지 않음', { ...ok, to: from }],
    ['기간이 상한을 넘음', { ...ok, to: new Date(from.getTime() + MAX_PERIOD_DAYS * DAY + 1) }],
    ['날짜가 아님', { ...ok, from: new Date('x') }],
    ['limit 0', { ...ok, limit: 0 }],
    ['limit 상한 초과', { ...ok, limit: MAX_PAGE_LIMIT + 1 }],
    ['limit 정수 아님', { ...ok, limit: 1.5 }],
    ['offset 음수', { ...ok, offset: -1 }],
    ['offset 상한 초과', { ...ok, offset: MAX_PAGE_OFFSET + 1 }],
  ])('%s 이면 거절한다', (_name, query) => {
    expect(() => consignmentWaybillPageOf(query)).toThrow(BadRequestError);
  });
});
