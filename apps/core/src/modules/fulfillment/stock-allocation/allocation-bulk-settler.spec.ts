import { ConflictException } from '@nestjs/common';
import { failureTagOf } from './allocation-bulk-settler';
import { StockAllocationBusyError } from './allocation-locks';

describe('일괄 맞추기의 실패 꼬리표', () => {
  it('HttpException 이면 응답의 code 를 쓴다 — 불변식이 깨진 상자가 그 키를 막은 것을 알아본다', () => {
    const error = new ConflictException({ code: 'FULFILLMENT_INVARIANT_VIOLATION', violations: [] });
    expect(failureTagOf(error)).toBe('FULFILLMENT_INVARIANT_VIOLATION');
  });

  it('응답에 code 가 없는 HttpException 은 클래스 이름', () => {
    expect(failureTagOf(new ConflictException('busy'))).toBe('ConflictException');
  });

  it('잠금 다툼은 STOCK_ALLOCATION_BUSY, 교착은 DEADLOCK_40P01', () => {
    expect(failureTagOf(new StockAllocationBusyError('deadlock'))).toBe('STOCK_ALLOCATION_BUSY');
    expect(failureTagOf(Object.assign(new Error('deadlock detected'), { code: '40P01' }))).toBe('DEADLOCK_40P01');
  });

  it('drizzle 가 감싼 드라이버 오류는 사슬을 따라가 code 를 쓰고, 없으면 클래스 이름', () => {
    const driver = Object.assign(new Error('connect ECONNREFUSED 10.0.0.1:5432'), { code: 'ECONNREFUSED' });
    expect(failureTagOf(new Error('Failed query', { cause: driver }))).toBe('ECONNREFUSED');
    expect(failureTagOf(new TypeError('x'))).toBe('TypeError');
  });
});
