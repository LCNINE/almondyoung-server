import { ConflictException } from '@nestjs/common';
import { PATH_METADATA } from '@nestjs/common/constants';
import { REQUIRED_PERMISSIONS_KEY } from '@app/authorization';
import { WalletRefundReviewController } from './wallet-refund-review.controller';

it('requires order cancellation permission to recheck a capped Wallet hold', async () => {
  const method = Object.getOwnPropertyDescriptor(WalletRefundReviewController.prototype, 'recheck')?.value;
  expect(Reflect.getMetadata(PATH_METADATA, WalletRefundReviewController)).toBe('admin/sales-orders');
  expect(Reflect.getMetadata(PATH_METADATA, method)).toBe(':salesOrderId/recheck-wallet-refund');
  expect(Reflect.getMetadata(REQUIRED_PERMISSIONS_KEY, method)).toEqual(['order.order.cancel']);

  const backlog = { requeueWalletReview: jest.fn().mockResolvedValueOnce(1).mockResolvedValueOnce(0) };
  const controller = new WalletRefundReviewController(backlog as never);
  await expect(controller.recheck('so-1')).resolves.toEqual({ status: 'queued' });
  await expect(controller.recheck('so-1')).rejects.toBeInstanceOf(ConflictException);
  expect(backlog.requeueWalletReview).toHaveBeenCalledTimes(2);
});

it('uses the same permission and returns the number requeued across the current tenant', async () => {
  const method = Object.getOwnPropertyDescriptor(WalletRefundReviewController.prototype, 'recheckAll')?.value;
  expect(Reflect.getMetadata(PATH_METADATA, method)).toBe('recheck-wallet-refunds');
  expect(Reflect.getMetadata(REQUIRED_PERMISSIONS_KEY, method)).toEqual(['order.order.cancel']);

  const backlog = { requeueAllWalletReviews: jest.fn().mockResolvedValueOnce(3).mockResolvedValueOnce(0) };
  const controller = new WalletRefundReviewController(backlog as never);
  await expect(controller.recheckAll()).resolves.toEqual({ queued: 3 });
  await expect(controller.recheckAll()).resolves.toEqual({ queued: 0 });
});
