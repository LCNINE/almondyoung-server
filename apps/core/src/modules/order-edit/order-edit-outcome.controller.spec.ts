import { BadRequestException } from '@nestjs/common';
import { OrderEditController } from './order-edit.controller';

describe('OrderEditController outcome', () => {
  const outcomes = { read: jest.fn(async () => ({ state: 'unknown', amendmentId: null })) };
  const controller = new OrderEditController({} as never, outcomes as never);
  const body = { salesOrderId: 'order-id', kind: 'recipient' as const };
  const user = { id: 'actor-id', roles: ['master'] };

  beforeEach(() => jest.clearAllMocks());

  it('본문에는 키 없이 받고 인증 actor와 헤더 키를 reader에 전달한다', async () => {
    await controller.outcome(body, ' key-in-memory ', user);

    expect(outcomes.read).toHaveBeenCalledWith(
      { salesOrderId: 'order-id', kind: 'recipient', idempotencyKey: 'key-in-memory' },
      { id: 'actor-id', roles: ['master'] },
    );
  });

  it('키 없는 조회는 reader 실행 전 거절한다', () => {
    expect(() => controller.outcome(body, undefined, user)).toThrow(BadRequestException);
    expect(outcomes.read).not.toHaveBeenCalled();
  });
});
