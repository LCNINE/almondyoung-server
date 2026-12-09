import { BadRequestException } from '@nestjs/common';
import { kstDateOf } from '../../inventory/replenishment/demand/calendar';
import { kstDayStart } from '../../sales-order/utils/kst-date.util';

/** 무기한 보류. 풀릴 날이 없으면 이 날로 저장한다 */
export const SHIP_HOLD_INDEFINITE_DATE = '9999-12-31';

/** 정한 날의 한국 시각 0시. 날짜 상한 정책은 이 변환과 별도로 정한다. */
export function shipHoldUntilFromDate(date: string): Date {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new BadRequestException('날짜는 YYYY-MM-DD 형식이어야 합니다');
  const until = kstDayStart(date);
  if (Number.isNaN(until.getTime()) || kstDateOf(until) !== date) {
    throw new BadRequestException('유효한 날짜를 입력해 주세요');
  }
  return until;
}
