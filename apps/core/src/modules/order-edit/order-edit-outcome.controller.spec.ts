import { BadRequestException } from '@nestjs/common';
import { REQUIRED_PERMISSIONS_KEY } from '@app/authorization';
import { OrderEditController } from './order-edit.controller';

describe('OrderEditController outcome', () => {
  const outcomes = { read: jest.fn(async () => ({ state: 'unknown', amendmentId: null })) };
  const readiness = { read: jest.fn(async () => ({ salesOrderId: 'order-id', checkedAt: '', actions: {} })) };
  const controller = new OrderEditController({} as never, outcomes as never, readiness as never);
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

  it('시작 가능 조회는 읽기 권한을 요구하고 인증 actor를 전달한다', async () => {
    expect(Reflect.getMetadata(REQUIRED_PERMISSIONS_KEY, controller.readinessForOrder)).toEqual(['order.order.read']);

    await controller.readinessForOrder('order-id', user);

    expect(readiness.read).toHaveBeenCalledWith('order-id', { id: 'actor-id', roles: ['master'] });
  });
});
