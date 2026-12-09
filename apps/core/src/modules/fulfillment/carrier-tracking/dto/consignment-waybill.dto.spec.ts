import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { ConsignmentWaybillQueryDto } from './consignment-waybill.dto';

const ok = { from: '2026-01-01T00:00:00+09:00', to: '2026-01-08T00:00:00+09:00', limit: '20', offset: '0' };

async function errors(input: Record<string, unknown>) {
  return validate(plainToInstance(ConsignmentWaybillQueryDto, input));
}

describe('위탁 출고 송장 조회 조건', () => {
  it('시간대가 붙은 기간과 정수 페이지를 받는다', async () => {
    expect(await errors(ok)).toEqual([]);
    expect(await errors({ ...ok, from: '2026-01-01T00:00:00Z' })).toEqual([]);
    expect(plainToInstance(ConsignmentWaybillQueryDto, ok)).toMatchObject({ limit: 20, offset: 0 });
  });

  it('다시 확인할 상자만 보기는 true/false 글자로만 받고, 없으면 끈 것과 같다', async () => {
    expect(await errors({ ...ok, needsCheck: 'true' })).toEqual([]);
    expect(await errors({ ...ok, needsCheck: 'false' })).toEqual([]);
    expect(plainToInstance(ConsignmentWaybillQueryDto, { ...ok, needsCheck: 'true' }).needsCheck).toBe(true);
    expect(plainToInstance(ConsignmentWaybillQueryDto, { ...ok, needsCheck: 'false' }).needsCheck).toBe(false);
    expect(plainToInstance(ConsignmentWaybillQueryDto, ok).needsCheck).toBeUndefined();
  });

  it.each([
    ['from 없음', { ...ok, from: undefined }],
    ['to 없음', { ...ok, to: undefined }],
    ['limit 없음', { ...ok, limit: undefined }],
    ['offset 없음', { ...ok, offset: undefined }],
    ['날짜만', { ...ok, from: '2026-01-01' }],
    ['시간대 없음', { ...ok, to: '2026-01-08T00:00:00' }],
    ['날짜 아님', { ...ok, from: 'yesterday' }],
    ['limit 소수', { ...ok, limit: '1.5' }],
    ['limit 지수 표기', { ...ok, limit: '1e2' }],
    ['offset 음수', { ...ok, offset: '-1' }],
    ['offset 앞자리 0', { ...ok, offset: '01' }],
    ['needsCheck 숫자', { ...ok, needsCheck: '1' }],
    ['needsCheck 대문자', { ...ok, needsCheck: 'TRUE' }],
  ])('%s 이면 거절한다', async (_name, input) => {
    expect(await errors(input)).not.toEqual([]);
  });
});
