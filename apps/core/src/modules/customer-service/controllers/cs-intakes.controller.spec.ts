import { ForbiddenException, UnauthorizedException } from '@nestjs/common';
import { PII_WRITE_KEY, REQUIRED_PERMISSIONS_KEY } from '@app/authorization';
import { CsIntakesController } from './cs-intakes.controller';

describe('주문 CS 접수 라우트', () => {
  const dto = { intakeId: 'intake-id', salesOrderId: 'order-id', initialStatus: 'open' as const, subject: '상담' };
  const service = { create: jest.fn() };
  const checkpoints = { check: jest.fn() };
  const controller = new CsIntakesController(service as never, checkpoints as never);
  const handler = Object.getOwnPropertyDescriptor(CsIntakesController.prototype, 'create')?.value as object;

  beforeEach(() => {
    service.create.mockReset();
    checkpoints.check.mockReset();
  });

  it('requires both CS write and order read before using the authenticated actor', async () => {
    expect(Reflect.getMetadata(REQUIRED_PERMISSIONS_KEY, handler)).toEqual(['cs.inquiry.write']);
    checkpoints.check.mockReturnValue(false);
    expect(() => controller.create(dto, { id: 'actor', roles: ['cs-only'] })).toThrow(ForbiddenException);
    expect(service.create).not.toHaveBeenCalled();

    checkpoints.check.mockReturnValue(true);
    await controller.create(dto, { id: 'actor', roles: ['cs', 'order'] });
    expect(checkpoints.check).toHaveBeenCalledWith('cs_intake.order_read', { roles: ['cs', 'order'] }, [
      'order.order.read',
    ]);
    expect(service.create).toHaveBeenCalledWith(dto, 'actor');
  });

  it('rejects a request without an authenticated actor', () => {
    checkpoints.check.mockReturnValue(true);
    expect(() => controller.create(dto, undefined)).toThrow(UnauthorizedException);
    expect(service.create).not.toHaveBeenCalled();
  });

  it('declares every free text input for PII write protection', () => {
    expect(Reflect.getMetadata(PII_WRITE_KEY, handler)).toMatchObject({
      fields: ['subject', 'description', 'externalThreadRef'],
    });
  });
});
