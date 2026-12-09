import { ExecutionContext, ForbiddenException, UnauthorizedException } from '@nestjs/common';
import { PATH_METADATA } from '@nestjs/common/constants';
import { PermissionGuard, REQUIRED_PERMISSIONS_KEY, enforcedPermissionProvidersForTesting } from '@app/authorization';
import { StockHoldCommandController } from './stock-hold-command.controller';

function context(handler: object, user: unknown): ExecutionContext {
  return {
    getType: () => 'http',
    getHandler: () => handler,
    getClass: () => StockHoldCommandController,
    switchToHttp: () => ({ getRequest: () => ({ user, headers: {}, cookies: {} }) }),
  } as unknown as ExecutionContext;
}

describe('배정 제외·해제 명령 경로', () => {
  it.each([
    ['exclude', ':id/allocation-exclude'],
    ['cancelExclude', ':id/allocation-exclude/cancel'],
    ['hold', ':id/ship-hold'],
    ['cancelHold', ':id/ship-hold/cancel'],
  ])('%s는 쓰기 권한이 필요하다', (method, path) => {
    const handler = Reflect.get(StockHoldCommandController.prototype, method) as object;
    expect(Reflect.getMetadata(PATH_METADATA, handler)).toBe(path);
    expect(Reflect.getMetadata(REQUIRED_PERMISSIONS_KEY, handler)).toEqual(['fulfillment.order.hold']);
    const provider = enforcedPermissionProvidersForTesting().find(
      (entry) => 'useValue' in entry && entry.useValue instanceof PermissionGuard,
    );
    if (!provider || !('useValue' in provider) || !(provider.useValue instanceof PermissionGuard)) {
      throw new Error('PermissionGuard provider missing');
    }
    expect(() => provider.useValue.canActivate(context(handler, { roles: ['intern'] }))).toThrow(ForbiddenException);
  });

  it('멱등 키와 인증 주체를 manager에 그대로 넘긴다', async () => {
    const exclude = jest.fn().mockResolvedValue({ shipmentId: 'box', changedItems: 1 });
    const cancel = jest.fn().mockResolvedValue({ shipmentId: 'box', changedItems: 1 });
    const controller = new StockHoldCommandController({ exclude, cancel } as never, { cancel: jest.fn() } as never);
    const dto = { reason: '검토' };
    expect(await controller.exclude('box', dto, 'same-key', { userId: 'actor', roles: ['admin'] })).toEqual({
      shipmentId: 'box',
      changedItems: 1,
    });
    expect(exclude).toHaveBeenCalledWith('box', dto, 'same-key', { id: 'actor', roles: ['admin'] });
    await controller.cancelExclude('box', dto, 'cancel-key', { id: 'actor', roles: ['admin'] });
    expect(cancel).toHaveBeenCalledWith('box', dto, 'cancel-key', { id: 'actor', roles: ['admin'] });
    expect(() => controller.exclude('box', dto, 'key', {})).toThrow(UnauthorizedException);
  });
});
