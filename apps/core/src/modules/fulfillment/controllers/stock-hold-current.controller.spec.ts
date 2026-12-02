import { ExecutionContext, ForbiddenException, ParseUUIDPipe } from '@nestjs/common';
import { PATH_METADATA } from '@nestjs/common/constants';
import { PermissionGuard, REQUIRED_PERMISSIONS_KEY, enforcedPermissionProvidersForTesting } from '@app/authorization';
import { PERMISSION_CATALOG } from '@app/authorization/permissions';
import { StockHoldCurrentController } from './stock-hold-current.controller';
import { isAllocationExcluded } from '../stock-hold/stock-hold-current.reader';

const handler = Reflect.get(StockHoldCurrentController.prototype, 'current') as (...args: unknown[]) => unknown;

function context(user: unknown): ExecutionContext {
  return {
    getType: () => 'http',
    getHandler: () => handler,
    getClass: () => StockHoldCurrentController,
    switchToHttp: () => ({ getRequest: () => ({ user, headers: {}, cookies: {} }) }),
  } as unknown as ExecutionContext;
}

describe('배정 제외·발송 보류 현재 상태 API', () => {
  it('기존 조회 경로를 읽기 권한으로만 노출하고, 권한 없는 사용자를 거절한다', () => {
    expect(Reflect.getMetadata(PATH_METADATA, handler)).toBe(':id/stock-hold');
    expect(Reflect.getMetadata(REQUIRED_PERMISSIONS_KEY, handler)).toEqual(['fulfillment.order.read']);

    const provider = enforcedPermissionProvidersForTesting().find(
      (entry) => 'useValue' in entry && entry.useValue instanceof PermissionGuard,
    );
    if (!provider || !('useValue' in provider) || !(provider.useValue instanceof PermissionGuard)) {
      throw new Error('PermissionGuard provider missing');
    }
    expect(() => provider.useValue.canActivate(context({ roles: ['user'] }))).toThrow(ForbiddenException);
  });

  it('조회는 reader에 위임하고, 잘못된 상자 id는 UUID 파이프가 거절한다', async () => {
    const load = jest.fn().mockResolvedValue({ shipmentId: 'valid', status: 'draft', items: [], orders: [] });
    const controller = new StockHoldCurrentController({ load } as never);

    expect(await controller.current('valid')).toEqual({ shipmentId: 'valid', status: 'draft', items: [], orders: [] });
    expect(load).toHaveBeenCalledWith('valid');
    await expect(new ParseUUIDPipe().transform('invalid', { type: 'param', data: 'id' })).rejects.toMatchObject({
      status: 400,
    });
  });

  it('기존 hold 등급과 #1542 제외를 혼동하지 않고 이전 우선 등급을 남긴다', () => {
    expect(isAllocationExcluded(null)).toBe(false);
    expect(isAllocationExcluded('priority')).toBe(true);
  });

  it('쓰기 권한은 조회와 분리하고 승인된 역할에만 준다', () => {
    const entry = PERMISSION_CATALOG.find((item) => item.key === 'fulfillment.order.hold');
    expect(entry).toMatchObject({
      grantOnFirstRegistration: ['admin', 'logistics_manager'],
      requires: ['fulfillment.order.read'],
    });
    expect(Object.getOwnPropertyNames(StockHoldCurrentController.prototype)).toEqual(['constructor', 'current']);
  });
});
