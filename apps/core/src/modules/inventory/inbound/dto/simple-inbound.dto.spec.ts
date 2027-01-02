import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { ReturnInboundDto } from './simple-inbound.dto';

describe('ReturnInboundDto 회송 사유', () => {
  const errorsOf = (extra: Record<string, unknown>) =>
    validateSync(
      plainToInstance(ReturnInboundDto, {
        lineId: 'aaaaaaaa-1111-4111-8111-111111111111',
        quantity: 1,
        idempotencyKey: 'k',
        ...extra,
      }),
    ).map((error) => error.property);

  it('없거나 255자까지면 받는다', () => {
    expect(errorsOf({})).toEqual([]);
    expect(errorsOf({ reason: '가'.repeat(255) })).toEqual([]);
  });

  it.each([
    ['256자', '가'.repeat(256)],
    ['글이 아닌 값', 3],
  ])('%s면 거절한다', (_label, reason) => {
    expect(errorsOf({ reason })).toEqual(['reason']);
  });
});
