import { Logger } from '@nestjs/common';
import { UserDeletionEventsConsumer } from './user-deletion-events.consumer';

describe('UserDeletionEventsConsumer', () => {
  beforeEach(() => jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined));
  afterEach(() => jest.restoreAllMocks());

  it('unlinks the purchase facts of a permanently deleted member', async () => {
    const facts = { forgetCustomer: jest.fn().mockResolvedValue(undefined) };
    const consumer = new UserDeletionEventsConsumer(facts as never);

    await consumer.onUserPermanentDeleted({ userId: 'user-1', deletedAt: '2026-07-16T01:00:00.000Z' });

    expect(facts.forgetCustomer).toHaveBeenCalledWith('user-1');
  });

  it('ignores an event without a user id', async () => {
    const facts = { forgetCustomer: jest.fn() };
    const consumer = new UserDeletionEventsConsumer(facts as never);

    await consumer.onUserPermanentDeleted({ userId: '', deletedAt: '2026-07-16T01:00:00.000Z' });

    expect(facts.forgetCustomer).not.toHaveBeenCalled();
  });
});
