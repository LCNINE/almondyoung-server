import { ExecutionContext, ForbiddenException, ParseUUIDPipe } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { PermissionGuard, REQUIRED_PERMISSIONS_KEY, enforcedPermissionProvidersForTesting } from '@app/authorization';
import { NotFoundError } from '@app/shared';
import { CarrierTrackingController } from './carrier-tracking.controller';
import { CarrierTrackingService } from '../carrier-tracking/carrier-tracking.service';

const handler = Reflect.get(CarrierTrackingController.prototype, 'consignmentWaybills') as (
  ...args: unknown[]
) => unknown;

function context(user: unknown): ExecutionContext {
  return {
    getType: () => 'http',
    getHandler: () => handler,
    getClass: () => CarrierTrackingController,
    switchToHttp: () => ({ getRequest: () => ({ user, headers: {}, cookies: {} }) }),
  } as unknown as ExecutionContext;
}

describe('위탁 화주 출고 송장 라우트', () => {
  const guard = enforcedPermissionProvidersForTesting().find(
    (provider) => 'useValue' in provider && provider.useValue instanceof PermissionGuard,
  );
  if (!guard || !('useValue' in guard) || !(guard.useValue instanceof PermissionGuard)) {
    throw new Error('PermissionGuard provider missing');
  }
  const permissionGuard: PermissionGuard = guard.useValue;

  it('출고 작업 조회 권한만 요구하고, 권한이 없으면 403이다', () => {
    expect(Reflect.getMetadata(REQUIRED_PERMISSIONS_KEY, handler)).toEqual(['fulfillment.shipment.read']);
    expect(() => permissionGuard.canActivate(context({ roles: ['user'] }))).toThrow(ForbiddenException);
  });

  it('화주 id 형식이 틀리면 400이다', async () => {
    const pipe = new ParseUUIDPipe();
    const id = randomUUID();
    await expect(pipe.transform(id, { type: 'param', data: 'holderId' })).resolves.toBe(id);
    await expect(pipe.transform('acme', { type: 'param', data: 'holderId' })).rejects.toMatchObject({ status: 400 });
  });

  it('조회 조건을 시각으로 바꿔 넘기고, 없음·DB 오류를 그대로 올린다', async () => {
    const forHolder = jest.fn();
    const service = new CarrierTrackingService({} as never, {} as never, { forHolder } as never);
    const holderId = randomUUID();
    const query = { from: '2026-01-01T00:00:00+09:00', to: '2026-01-02T00:00:00+09:00', limit: 10, offset: 20 };

    forHolder.mockResolvedValueOnce({ rows: [], mixed: [], total: 0 });
    await expect(service.consignmentWaybills(holderId, query)).resolves.toMatchObject({ total: 0 });
    expect(forHolder).toHaveBeenCalledWith(holderId, {
      from: new Date('2025-12-31T15:00:00Z'),
      to: new Date('2026-01-01T15:00:00Z'),
      limit: 10,
      offset: 20,
      needsCheck: false,
    });

    forHolder.mockResolvedValueOnce({ rows: [], mixed: [], total: 0 });
    await service.consignmentWaybills(holderId, { ...query, needsCheck: true });
    expect(forHolder).toHaveBeenLastCalledWith(holderId, expect.objectContaining({ needsCheck: true }));

    forHolder.mockRejectedValueOnce(new NotFoundError('화주를 찾을 수 없습니다.'));
    await expect(service.consignmentWaybills(holderId, query)).rejects.toBeInstanceOf(NotFoundError);

    const dbError = new Error('connection terminated');
    forHolder.mockRejectedValueOnce(dbError);
    await expect(service.consignmentWaybills(holderId, query)).rejects.toBe(dbError);
  });
});
