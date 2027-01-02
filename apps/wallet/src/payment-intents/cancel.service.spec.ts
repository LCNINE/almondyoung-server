import { CancelService } from './cancel.service';

// ─── Test context ─────────────────────────────────────────────────────────────

function makeIntent(
  overrides: Partial<{ id: string; userId: string | null; currency: string; payableAmount: number }> = {},
) {
  return {
    id: overrides.id ?? 'intent-1',
    userId: overrides.userId ?? 'user-1',
    currency: overrides.currency ?? 'KRW',
    payableAmount: overrides.payableAmount ?? 59300,
  };
}

function makeContext() {
  const chargeReleaseService = {
    releaseIntentCharges: jest.fn().mockResolvedValue(undefined),
  };
  const stateTransitionService = {
    transitionIntent: jest.fn().mockResolvedValue(undefined),
  };

  const chargesService = { findActiveByIntentAndOperation: jest.fn().mockResolvedValue(null) };
  const set = jest.fn().mockReturnValue({ where: jest.fn().mockResolvedValue(undefined) });
  const tx = { update: jest.fn().mockReturnValue({ set }) };
  const dbService = { db: { transaction: jest.fn((run: (t: unknown) => unknown) => run(tx)) } };

  const service = new CancelService(
    chargeReleaseService as never,
    stateTransitionService as never,
    chargesService as never,
    dbService as never,
  );

  return { service, chargeReleaseService, stateTransitionService, chargesService, set, tx };
}

// ─── Tests ────────────────────────────────────────────────────────────────────

describe('CancelService', () => {
  it('releases the intent charges and transitions the intent to CANCELED', async () => {
    const intent = makeIntent();
    const { service, chargeReleaseService, stateTransitionService } = makeContext();

    await service.cancel(intent as never, 'corr-1');

    // Charge/hold release is delegated to the shared ChargeReleaseService.
    expect(chargeReleaseService.releaseIntentCharges).toHaveBeenCalledWith(intent, 'corr-1');

    // The intent itself is moved to CANCELED with the user-cancel reason.
    expect(stateTransitionService.transitionIntent).toHaveBeenCalledWith(
      'intent-1',
      'CANCELED',
      expect.objectContaining({ reasonCode: 'USER_CANCELED', triggeredByType: 'USER' }),
    );
  });

  it('구독 청구 intent 취소 시 subscriberRef/Type 을 CANCELED 이벤트 payload 에 실어 membership 이 라우팅하게 한다', async () => {
    // Finding 2: 취소 이벤트에 subscriber 정보가 없으면 membership 이 어느 계약인지 몰라 billingInProgress 를
    // 해제하지 못한다. intent.metadata 의 subscriberRef/Type 을 성공/실패 경로와 동일하게 payload 에 실어준다.
    const intent = {
      ...makeIntent(),
      metadata: { subscriberRef: 'contract-9', subscriberType: 'MEMBERSHIP', purpose: 'SUBSCRIPTION' },
    };
    const { service, stateTransitionService } = makeContext();

    await service.cancel(intent as never, 'corr-1');

    const opts = stateTransitionService.transitionIntent.mock.calls[0][2];
    expect(opts.outboxEvent.payload).toMatchObject({ subscriberRef: 'contract-9', subscriberType: 'MEMBERSHIP' });
  });

  describe('주문을 만들 수 없어 취소할 때 (#1937)', () => {
    const intent = {
      ...makeIntent(),
      metadata: { orderName: '아몬드', customerEmail: 'buyer@shop.test', customerName: '구매자' },
    };

    it('닫기 전에 읽은 계좌와 이유를 취소 이벤트에 싣는다', async () => {
      const { service, chargeReleaseService, stateTransitionService, chargesService } = makeContext();
      let account: unknown = { nextAction: { bankName: '신한은행', accountNumber: '110-1' } };
      chargesService.findActiveByIntentAndOperation.mockImplementation(async () =>
        account ? { responsePayload: account } : null,
      );
      chargeReleaseService.releaseIntentCharges.mockImplementation(async () => {
        account = null;
      });

      await service.cancel(intent as never, 'corr-1', 'COUPON');

      const context = stateTransitionService.transitionIntent.mock.calls[0][2];
      expect(context).toMatchObject({ triggeredByType: 'SYSTEM', reasonCode: 'ORDER_REJECTED' });
      expect(context.outboxEvent.payload).toMatchObject({
        orderRejection: 'COUPON',
        bankName: '신한은행',
        accountNumber: '110-1',
        email: 'buyer@shop.test',
        customerName: '구매자',
      });
    });

    it('결제 화면이 읽을 이유를 상태 전이와 같은 트랜잭션에서 남기고 기존 metadata 는 지킨다', async () => {
      const { service, stateTransitionService, set, tx } = makeContext();

      await service.cancel(intent as never, 'corr-1', 'OUT_OF_STOCK');

      expect(set).toHaveBeenCalledWith({ metadata: { ...intent.metadata, orderRejection: 'OUT_OF_STOCK' } });
      expect(stateTransitionService.transitionIntent.mock.calls[0][4]).toBe(tx);
    });

    it('계좌를 닫지 못하면 취소로 넘기지 않는다', async () => {
      const { service, chargeReleaseService, stateTransitionService, set } = makeContext();
      chargeReleaseService.releaseIntentCharges.mockRejectedValue(new Error('CANCEL_FAILED'));

      await expect(service.cancel(intent as never, 'corr-1', 'COUPON')).rejects.toThrow('CANCEL_FAILED');

      expect(set).not.toHaveBeenCalled();
      expect(stateTransitionService.transitionIntent).not.toHaveBeenCalled();
    });

    it('고객이 직접 취소하면 거절 이유가 실리지 않는다', async () => {
      const { service, stateTransitionService } = makeContext();

      await service.cancel(intent as never, 'corr-1');

      expect(stateTransitionService.transitionIntent.mock.calls[0][2].outboxEvent.payload).not.toHaveProperty(
        'orderRejection',
      );
    });
  });
});
