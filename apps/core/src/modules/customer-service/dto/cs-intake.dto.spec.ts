import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { randomUUID } from 'node:crypto';
import { CreateCsIntakeDto, CsIntakeOutcomeQueryDto, CsIntakeRecentQueryDto } from './cs-intake.dto';

describe('CS 접수 키', () => {
  const input = (idempotencyKey: string) =>
    plainToInstance(CreateCsIntakeDto, {
      intakeId: randomUUID(),
      idempotencyKey,
      salesOrderId: randomUUID(),
      kind: 'create',
      case: { subject: '합성 문의' },
    });

  it('임의 문자열을 키로 저장하지 못하게 UUID만 받는다', async () => {
    const errors = await validate(input('고객 연락처 등 임의 값'), { whitelist: true });
    expect(errors.some((error) => error.property === 'idempotencyKey')).toBe(true);
    expect(await validate(input(randomUUID()), { whitelist: true })).toEqual([]);
  });

  it('본문의 고객·담당자 필드를 허용하지 않는다', async () => {
    for (const field of ['customerId', 'customerName', 'assignedTo', 'metadata'] as const) {
      const dto = input(randomUUID());
      Object.assign(dto.case!, { [field]: field === 'metadata' ? { source: 'untrusted' } : randomUUID() });
      const errors = await validate(dto, { whitelist: true });
      expect(errors.some((error) => error.property === 'case')).toBe(true);
    }
  });

  it('결과·최근 조회 본문은 UUID만 받는다', async () => {
    expect(await validate(plainToInstance(CsIntakeOutcomeQueryDto, { intakeId: randomUUID() }))).toEqual([]);
    expect(await validate(plainToInstance(CsIntakeRecentQueryDto, { salesOrderId: randomUUID() }))).toEqual([]);
    expect(await validate(plainToInstance(CsIntakeOutcomeQueryDto, { intakeId: 'not-uuid' }))).not.toEqual([]);
    expect(await validate(plainToInstance(CsIntakeRecentQueryDto, { salesOrderId: 'not-uuid' }))).not.toEqual([]);
  });
});
