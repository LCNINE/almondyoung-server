import { ExecutionContext, ForbiddenException, ParseUUIDPipe } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { PermissionGuard, REQUIRED_PERMISSIONS_KEY, enforcedPermissionProvidersForTesting } from '@app/authorization';
import { ReservationController } from './reservation.controller';

const handler = Reflect.get(ReservationController.prototype, 'getReservationsByFulfillmentOrder') as (
  ...args: unknown[]
) => unknown;

function context(user: unknown): ExecutionContext {
  return {
    getType: () => 'http',
    getHandler: () => handler,
    getClass: () => ReservationController,
    switchToHttp: () => ({ getRequest: () => ({ user, headers: {}, cookies: {} }) }),
  } as unknown as ExecutionContext;
}

describe('FO reservations controller contract', () => {
  const guard = enforcedPermissionProvidersForTesting().find(
    (provider) => 'useValue' in provider && provider.useValue instanceof PermissionGuard,
  );

  if (!guard || !('useValue' in guard) || !(guard.useValue instanceof PermissionGuard)) {
    throw new Error('PermissionGuard provider missing');
  }
  const permissionGuard: PermissionGuard = guard.useValue;

  it('재고 읽기 권한만 요구하고 권한이 없으면 403이다', () => {
    expect(Reflect.getMetadata(REQUIRED_PERMISSIONS_KEY, handler)).toEqual(['inventory.stock.read']);
    expect(() => permissionGuard.canActivate(context({ roles: ['user'] }))).toThrow(ForbiddenException);
  });

  it('UUID 형식 오류는 400이다', async () => {
    const pipe = new ParseUUIDPipe({ version: '4' });
    const foId = randomUUID();

    await expect(pipe.transform(foId, { type: 'param', data: 'foId' })).resolves.toBe(foId);
    await expect(pipe.transform('not-a-uuid', { type: 'param', data: 'foId' })).rejects.toMatchObject({ status: 400 });
  });
});
