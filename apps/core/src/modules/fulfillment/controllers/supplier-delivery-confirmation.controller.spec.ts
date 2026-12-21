import { BadRequestException } from '@nestjs/common';
import { PII_RESPONSE_KEY, REQUIRED_PERMISSIONS_KEY } from '@app/authorization';
import { SupplierDeliveryConfirmationController } from './supplier-delivery-confirmation.controller';
import { SupplierDeliveryConfirmationService } from '../supplier-shipment/supplier-delivery-confirmation.service';

describe('SupplierDeliveryConfirmationController', () => {
  it('읽기 권한과 근거 원문 권한을 분리한다', () => {
    const candidate: unknown = Object.getOwnPropertyDescriptor(
      SupplierDeliveryConfirmationController.prototype,
      'getRecord',
    )?.value;
    if (typeof candidate !== 'function') throw new Error('배송 확인 기록 라우트가 없습니다.');
    const handler = candidate;

    expect(Reflect.getMetadata(REQUIRED_PERMISSIONS_KEY, handler)).toEqual(['fulfillment.shipment.read']);
    expect(Reflect.getMetadata(PII_RESPONSE_KEY, handler)).toMatchObject({
      fields: { evidence: 'text' },
      rawWithByField: { evidence: ['fulfillment.supplier.delivery_confirm'] },
    });
  });

  it('Idempotency-Key 가 없으면 기록을 시작하지 않고 400을 낸다', () => {
    const confirm = jest.fn();
    const controller = new SupplierDeliveryConfirmationController({
      confirm,
    } as unknown as SupplierDeliveryConfirmationService);

    expect(() => controller.confirm('shipment-id', { evidence: '확인함' }, undefined, { id: 'operator-id' })).toThrow(
      BadRequestException,
    );
    expect(confirm).not.toHaveBeenCalled();
  });
});
