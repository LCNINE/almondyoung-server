import { RefundEventHandler } from './refund-event-handler.service';

/**
 * 환불 이벤트 처리 중 DB 오류가 원본 그대로 올라가는지 고정한다.
 * «계약 없음» 으로 바꿔 던지면 dead letter 와 로그에 틀린 원인이 남는다.
 */
describe('RefundEventHandler — DB 오류', () => {
  const dbError = new Error('Failed query: update "subscription_contracts" …', {
    cause: new Error('deadlock detected'),
  });
  const handler = new RefundEventHandler({ db: { transaction: () => Promise.reject(dbError) } } as never, {} as never);

  it('환불 완료 처리', async () => {
    await expect(
      handler.handleRefundCompleted({
        contractId: 'c-1',
        userId: 'u-1',
        amount: 9900,
        walletTransactionId: 'w-1',
        completedAt: '2026-12-30T00:00:00.000Z',
      }),
    ).rejects.toBe(dbError);
  });

  it('환불 실패 처리', async () => {
    await expect(
      handler.handleRefundFailed({ contractId: 'c-1', userId: 'u-1', errorMessage: '잔액 부족' }),
    ).rejects.toBe(dbError);
  });
});
