import { SubscriptionCancellationService } from './subscription-cancellation.service';

describe('SubscriptionCancellationService.markManualRefundCompleted', () => {
  function createService(
    options: {
      lastPaymentIntentId?: string | null;
      alreadyRefundedAmount?: number;
      pendingRefundAmount?: number;
      walletRefunds?: Array<{
        id: string;
        status: string;
        amount: number;
        reasonCode: string | null;
        execution: string;
      }>;
    } = {},
  ) {
    const contract = {
      id: 'contract-1',
      userId: 'user-1',
      refundRequested: true,
      refundCompleted: false,
      eligibleRefundAmount: 9900,
      refundResolutionSubmittedAt: new Date('2026-12-08T00:00:00Z'),
      lastPaymentIntentId: options.lastPaymentIntentId === undefined ? 'intent-1' : options.lastPaymentIntentId,
    };
    const contractReader = {
      findById: jest.fn().mockResolvedValue(contract),
      findManualRefundAccount: jest.fn().mockResolvedValue(null),
    };
    const cancellationManager = { recordRefundOutcome: jest.fn().mockResolvedValue(undefined) };
    const paymentClientService = {
      getRefundability: jest.fn().mockResolvedValue({
        pendingRefundAmount: options.pendingRefundAmount ?? 0,
        alreadyRefundedAmount: options.alreadyRefundedAmount ?? 0,
      }),
      recordSettledManualRefund: jest.fn().mockResolvedValue({ recorded: true }),
      listWalletRefunds: jest.fn().mockResolvedValue(options.walletRefunds ?? []),
    };
    const service = new SubscriptionCancellationService(
      contractReader as never,
      {} as never,
      cancellationManager as never,
      {} as never,
      {} as never,
      paymentClientService as never,
      {} as never,
      {} as never,
      {} as never,
    );

    return { service, cancellationManager, paymentClientService };
  }

  it('records completion after wallet call succeeds', async () => {
    const { service, cancellationManager, paymentClientService } = createService();

    const result = await service.markManualRefundCompleted('contract-1', 'admin-1', { amount: 9000 });

    expect(paymentClientService.recordSettledManualRefund).toHaveBeenCalledWith('intent-1', 9000, 'contract-1');
    expect(cancellationManager.recordRefundOutcome).toHaveBeenCalledWith(
      'contract-1',
      'user-1',
      9900,
      expect.objectContaining({ status: 'SUCCEEDED', refundedAmount: 9000, errorCode: 'MANUAL_TRANSFER_CONFIRMED' }),
      { causedBy: 'ADMIN', causedByUserId: 'admin-1' },
    );
    expect(paymentClientService.recordSettledManualRefund.mock.invocationCallOrder[0]).toBeLessThan(
      cancellationManager.recordRefundOutcome.mock.invocationCallOrder[0],
    );
    expect(result.refundedAmount).toBe(9000);
  });

  it('does not record completion when wallet call fails', async () => {
    const { service, cancellationManager, paymentClientService } = createService();
    paymentClientService.recordSettledManualRefund.mockRejectedValueOnce(new Error('wallet 503'));

    await expect(service.markManualRefundCompleted('contract-1', 'admin-1', {})).rejects.toThrow('wallet 503');
    expect(cancellationManager.recordRefundOutcome).not.toHaveBeenCalled();
  });

  it('결제 기록이 없는 계약은 wallet 을 부르지 않고 완료를 기록한다', async () => {
    const { service, cancellationManager, paymentClientService } = createService({ lastPaymentIntentId: null });

    await service.markManualRefundCompleted('contract-1', 'admin-1', {});

    expect(paymentClientService.recordSettledManualRefund).not.toHaveBeenCalled();
    expect(cancellationManager.recordRefundOutcome).toHaveBeenCalledTimes(1);
  });

  it('PG 로 이미 나간 환불은 wallet 에 다시 기록하지 않는다', async () => {
    const { service, cancellationManager, paymentClientService } = createService({ alreadyRefundedAmount: 9900 });

    await service.markManualRefundCompleted('contract-1', 'admin-1', {});

    expect(paymentClientService.recordSettledManualRefund).not.toHaveBeenCalled();
    expect(cancellationManager.recordRefundOutcome).toHaveBeenCalledWith(
      'contract-1',
      'user-1',
      9900,
      expect.objectContaining({ errorCode: 'PG_REFUND_ALREADY_SETTLED' }),
      expect.anything(),
    );
  });

  it('resumes pending manual refund: 지난번 호출이 wallet 에 남긴 수동 송금 대기 행은 막지 않고 이어서 완료한다', async () => {
    const { service, cancellationManager, paymentClientService } = createService({
      pendingRefundAmount: 9900,
      walletRefunds: [
        {
          id: 'r1',
          status: 'PENDING',
          amount: 9900,
          reasonCode: 'MEMBERSHIP_MANUAL_TRANSFER:contract-1',
          execution: 'MANUAL',
        },
      ],
    });

    await service.markManualRefundCompleted('contract-1', 'admin-1', {});

    expect(paymentClientService.recordSettledManualRefund).toHaveBeenCalledWith('intent-1', 9900, 'contract-1');
    expect(cancellationManager.recordRefundOutcome).toHaveBeenCalledWith(
      'contract-1',
      'user-1',
      9900,
      expect.objectContaining({ errorCode: 'MANUAL_TRANSFER_CONFIRMED' }),
      expect.anything(),
    );
  });

  it('다른 확정 대기 환불은 그대로 막는다', async () => {
    const { service, cancellationManager, paymentClientService } = createService({
      pendingRefundAmount: 9900,
      walletRefunds: [
        {
          id: 'r1',
          status: 'PENDING',
          amount: 9900,
          reasonCode: 'MEMBERSHIP_MANUAL_TRANSFER:contract-9',
          execution: 'MANUAL',
        },
      ],
    });

    await expect(service.markManualRefundCompleted('contract-1', 'admin-1', {})).rejects.toThrow('확정 대기');
    expect(paymentClientService.recordSettledManualRefund).not.toHaveBeenCalled();
    expect(cancellationManager.recordRefundOutcome).not.toHaveBeenCalled();
  });
});
