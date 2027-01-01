import type { RefundWait } from '@/lib/api/domains/orders/refund-wait.shape';
import type { RefundDto } from '@/lib/types/dto/wallet';
import {
  csCancelHref,
  isFullRefund,
  refundWaitText,
  refundWaitUnstopped,
} from './refund-wait';

const refund = (status: string, amount: number) =>
  ({ status, amount }) as RefundDto;
const wait = (over: Partial<RefundWait> = {}): RefundWait => ({
  salesOrderId: 'so-1',
  requestedAt: '2026-01-01T00:00:00Z',
  refundState: 'pending',
  outcome: null,
  held: true,
  runningBatches: [],
  shipsElsewhere: false,
  lastError: null,
  ...over,
});

it('끝난 환불과 처리 중인 환불을 더해 전액인지 정하고, 실패한 환불은 세지 않는다', () => {
  const intent = {
    payableAmount: 1000,
    refunds: [refund('SUCCEEDED', 300), refund('PENDING', 200), refund('FAILED', 500)],
  };
  expect(isFullRefund(intent, 499)).toBe(false);
  expect(isFullRefund(intent, 500)).toBe(true);
  expect(isFullRefund({ payableAmount: 0, refunds: [] }, 0)).toBe(false);
});

it('실패했거나 보낸 환불이 없을 때만 보류를 풀 수 있다', () => {
  expect(refundWaitText(wait())?.canRelease).toBe(false);
  expect(refundWaitText(wait({ refundState: 'unknown' }))?.canRelease).toBe(false);
  expect(refundWaitText(wait({ refundState: 'completed', lastError: '거절' }))).toMatchObject({
    canRelease: false,
    body: expect.stringContaining('거절'),
  });
  expect(refundWaitText(wait({ refundState: 'failed' }))?.canRelease).toBe(true);
  expect(refundWaitText(wait({ refundState: 'not_sent' }))?.canRelease).toBe(true);
});

it('멈추지 않았으면 멈췄다고 쓰지 않고, 끝난 기다림은 숨긴다', () => {
  expect(refundWaitText(wait({ held: false }))?.body).not.toContain('멈춰 두었어요');
  expect(refundWaitText(wait({ outcome: 'cancelled' }))).toBeNull();
  expect(refundWaitText(wait({ outcome: 'released' }))).toBeNull();
  expect(refundWaitText(wait({ outcome: 'shipped' }))?.title).toContain('이미 출고된');
});

it('보류로 멈추지 못한 상자를 따로 알린다', () => {
  expect(refundWaitUnstopped(wait())).toEqual([]);
  expect(
    refundWaitUnstopped(
      wait({ runningBatches: [{ id: 'b', batchNumber: 'B1' }], shipsElsewhere: true })
    )
  ).toHaveLength(2);
});

it('주문을 모르면 CS 첫 화면으로 보낸다', () => {
  expect(csCancelHref('so-1')).toBe('/cs/management?orderId=so-1');
  expect(csCancelHref(null)).toBe('/cs/management');
});
