import { Logger } from '@nestjs/common';
import type { GatewayRefundEventPayload } from '@packages/event-contracts/streams/payment.stream';
import { WalletRefundEventsConsumer } from './wallet-refund-events.consumer';

describe('WalletRefundEventsConsumer', () => {
  beforeEach(() => jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined));
  afterEach(() => jest.restoreAllMocks());

  it('passes the refund to the facts service with its intent, user and amount', async () => {
    const facts = { recordRefund: jest.fn().mockResolvedValue(undefined) };
    const consumer = new WalletRefundEventsConsumer(facts as never);
    const payload: GatewayRefundEventPayload = {
      refundId: 'refund-1',
      chargeId: 'charge-1',
      intentId: 'intent-1',
      userId: 'user-1',
      status: 'SUCCEEDED',
      amount: 3000,
      currency: 'KRW',
      occurredAt: '2026-07-16T01:00:00.000Z',
    };

    await consumer.onRefundSucceeded(payload);

    expect(facts.recordRefund).toHaveBeenCalledWith({
      refundId: 'refund-1',
      intentId: 'intent-1',
      userId: 'user-1',
      amount: 3000,
      status: 'SUCCEEDED',
      occurredAt: new Date('2026-07-16T01:00:00.000Z'),
    });
  });
});
