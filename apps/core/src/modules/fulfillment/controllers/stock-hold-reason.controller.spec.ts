import { ExecutionContext, ForbiddenException, ParseUUIDPipe, UnauthorizedException } from '@nestjs/common';
import { PATH_METADATA } from '@nestjs/common/constants';
import { PermissionGuard, REQUIRED_PERMISSIONS_KEY, enforcedPermissionProvidersForTesting } from '@app/authorization';
import { StockHoldReasonController } from './stock-hold-reason.controller';

const handler = Reflect.get(StockHoldReasonController.prototype, 'reasons') as object;

function context(user: unknown): ExecutionContext {
  return {
    getType: () => 'http',
    getHandler: () => handler,
    getClass: () => StockHoldReasonController,
    switchToHttp: () => ({ getRequest: () => ({ user, headers: {}, cookies: {} }) }),
  } as unknown as ExecutionContext;
}

describe('보류 사유 별도 조회 경로', () => {
  it('전용 권한을 요구하며 첫 부여 역할에는 열리지 않는다', () => {
    expect(Reflect.getMetadata(PATH_METADATA, handler)).toBe(':id/stock-hold/reasons/:fulfillmentOrderId');
    expect(Reflect.getMetadata(REQUIRED_PERMISSIONS_KEY, handler)).toEqual(['fulfillment.hold_reason.read']);

    const provider = enforcedPermissionProvidersForTesting().find(
      (entry) => 'useValue' in entry && entry.useValue instanceof PermissionGuard,
    );
    if (!provider || !('useValue' in provider) || !(provider.useValue instanceof PermissionGuard)) {
      throw new Error('PermissionGuard provider missing');
    }
    expect(() => provider.useValue.canActivate(context({ roles: ['admin'] }))).toThrow(ForbiddenException);
  });

  it('인증 주체와 주문 조회 의존성을 확인한 뒤 두 UUID를 reader에 전달한다', async () => {
    const load = jest.fn().mockResolvedValue({ shipmentId: 'box', fulfillmentOrderId: 'order', items: [], order: {} });
    const check = jest.fn().mockReturnValue(true);
    const controller = new StockHoldReasonController({ load } as never, { check } as never);

    await controller.reasons('box', 'order', { sub: 'actor', userId: 'other-claim', roles: ['reason_reader'] });
    expect(check).toHaveBeenCalledWith('fulfillment.hold_reason_read', { roles: ['reason_reader'] }, [
      'fulfillment.order.read',
    ]);
    expect(load).toHaveBeenCalledWith('box', 'order', 'actor');

    check.mockReturnValue(false);
    expect(() => controller.reasons('box', 'order', { id: 'actor', roles: [] })).toThrow(ForbiddenException);
    expect(() => controller.reasons('box', 'order', {})).toThrow(UnauthorizedException);
    expect(load).toHaveBeenCalledTimes(1);

    await expect(
      new ParseUUIDPipe().transform('invalid', { type: 'param', data: 'fulfillmentOrderId' }),
    ).rejects.toMatchObject({
      status: 400,
    });
  });
});
