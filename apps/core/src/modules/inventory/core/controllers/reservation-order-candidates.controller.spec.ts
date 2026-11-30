import { ExecutionContext, ForbiddenException } from '@nestjs/common';
import { PermissionGuard, REQUIRED_PERMISSIONS_KEY, enforcedPermissionProvidersForTesting } from '@app/authorization';
import { ReservationController } from './reservation.controller';

const handler = Reflect.get(ReservationController.prototype, 'getOrderCandidates') as (...args: unknown[]) => unknown;

function context(user: unknown): ExecutionContext {
  return {
    getType: () => 'http',
    getHandler: () => handler,
    getClass: () => ReservationController,
    switchToHttp: () => ({ getRequest: () => ({ user, headers: {}, cookies: {} }) }),
  } as unknown as ExecutionContext;
}

describe('reservation order candidates permission', () => {
  const guard = enforcedPermissionProvidersForTesting().find(
    (provider) => 'useValue' in provider && provider.useValue instanceof PermissionGuard,
  );

  if (!guard || !('useValue' in guard) || !(guard.useValue instanceof PermissionGuard)) {
    throw new Error('PermissionGuard provider missing');
  }
  const permissionGuard: PermissionGuard = guard.useValue;

  it('새 조회에 재고 읽기 권한만 요구한다', () => {
    expect(Reflect.getMetadata(REQUIRED_PERMISSIONS_KEY, handler)).toEqual(['inventory.stock.read']);
  });

  it('재고 읽기 권한이 없는 사용자에게 403을 준다', () => {
    expect(() => permissionGuard.canActivate(context({ roles: ['user'] }))).toThrow(ForbiddenException);
  });
});
