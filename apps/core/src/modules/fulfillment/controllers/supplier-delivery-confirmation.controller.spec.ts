import { BadRequestException } from '@nestjs/common';
import { SupplierDeliveryConfirmationController } from './supplier-delivery-confirmation.controller';
import { SupplierDeliveryConfirmationService } from '../supplier-shipment/supplier-delivery-confirmation.service';

describe('SupplierDeliveryConfirmationController', () => {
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
