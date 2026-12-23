import { BadRequestException } from '@nestjs/common';
import { CashReceiptsAdminController } from './cash-receipts-admin.controller';

const REQUIRED_PERMISSIONS_KEY = 'required_permissions';

function controllerWith(service: Record<string, jest.Mock>) {
  return new CashReceiptsAdminController(service as never);
}

function permissionOf(method: keyof CashReceiptsAdminController): unknown {
  return Reflect.getMetadata(REQUIRED_PERMISSIONS_KEY, CashReceiptsAdminController.prototype[method]);
}

describe('CashReceiptsAdminController 효성 확인 필요', () => {
  it('viewing needs payment.payment.read and retrying needs payment.payment.write', () => {
    expect(permissionOf('listAttention')).toEqual(['payment.payment.read']);
    expect(permissionOf('countAttention')).toEqual(['payment.payment.read']);
    expect(permissionOf('retry')).toEqual(['payment.payment.write']);
    expect(permissionOf('retryAudit')).toEqual(['payment.payment.write']);
  });

  it('passes a known reason through and no reason as undefined', async () => {
    const listHyosungAttention = jest.fn().mockResolvedValue({ data: [], lastAuditAt: null });
    const controller = controllerWith({ listHyosungAttention });

    await controller.listAttention('CANCEL_REJECTED');
    await controller.listAttention();

    expect(listHyosungAttention).toHaveBeenNthCalledWith(1, 'CANCEL_REJECTED');
    expect(listHyosungAttention).toHaveBeenNthCalledWith(2, undefined);
  });

  it('rejects an unknown reason with 400', async () => {
    const listHyosungAttention = jest.fn();

    await expect(controllerWith({ listHyosungAttention }).listAttention('NOPE')).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(listHyosungAttention).not.toHaveBeenCalled();
  });

  it('delegates count and both retries', async () => {
    const service = {
      countHyosungAttention: jest.fn().mockResolvedValue({ count: 3 }),
      retryHyosungReceipt: jest.fn().mockResolvedValue({ receiptId: 'r-1', status: 'ISSUED', attentionReason: null }),
      retryHyosungAudit: jest.fn().mockResolvedValue({ providerReceiptId: 'p-1', resolved: true }),
    };
    const controller = controllerWith(service);

    await expect(controller.countAttention()).resolves.toEqual({ count: 3 });
    await expect(controller.retry('r-1')).resolves.toMatchObject({ receiptId: 'r-1' });
    await expect(controller.retryAudit('p-1')).resolves.toEqual({ providerReceiptId: 'p-1', resolved: true });
    expect(service.retryHyosungReceipt).toHaveBeenCalledWith('r-1');
    expect(service.retryHyosungAudit).toHaveBeenCalledWith('p-1');
  });
});
