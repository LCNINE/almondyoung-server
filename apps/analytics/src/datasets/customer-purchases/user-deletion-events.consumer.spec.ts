import { Logger } from '@nestjs/common';
import { UserDeletionEventsConsumer } from './user-deletion-events.consumer';

describe('UserDeletionEventsConsumer', () => {
  beforeEach(() => jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined));
  afterEach(() => jest.restoreAllMocks());

  it('unlinks the purchase facts and deletes the ledger questions and the ledger link of a permanently deleted member', async () => {
    const facts = { forgetCustomer: jest.fn().mockResolvedValue(undefined) };
    const questions = { deleteByUser: jest.fn().mockResolvedValue(undefined) };
    const links = { forgetMember: jest.fn().mockResolvedValue({ customerCode: null, forgotten: false }) };
    const consumer = new UserDeletionEventsConsumer(facts as never, questions as never, links as never);

    await consumer.onUserPermanentDeleted({ userId: 'user-1', deletedAt: '2026-07-16T01:00:00.000Z' });

    expect(facts.forgetCustomer).toHaveBeenCalledWith('user-1');
    expect(questions.deleteByUser).toHaveBeenCalledWith('user-1');
    expect(links.forgetMember).toHaveBeenCalledWith('user-1');
  });

  it('ignores an event without a user id', async () => {
    const facts = { forgetCustomer: jest.fn() };
    const questions = { deleteByUser: jest.fn() };
    const links = { forgetMember: jest.fn().mockResolvedValue({ customerCode: null, forgotten: false }) };
    const consumer = new UserDeletionEventsConsumer(facts as never, questions as never, links as never);

    await consumer.onUserPermanentDeleted({ userId: '', deletedAt: '2026-07-16T01:00:00.000Z' });

    expect(facts.forgetCustomer).not.toHaveBeenCalled();
    expect(questions.deleteByUser).not.toHaveBeenCalled();
    expect(links.forgetMember).not.toHaveBeenCalled();
  });

  it('deletes only the ledger link of a withdrawn member — purchase facts and questions wait for permanent deletion', async () => {
    const facts = { forgetCustomer: jest.fn() };
    const questions = { deleteByUser: jest.fn() };
    const links = { forgetMember: jest.fn().mockResolvedValue({ customerCode: 'C-AAAAAAAAAAAA', forgotten: true }) };
    const consumer = new UserDeletionEventsConsumer(facts as never, questions as never, links as never);

    await consumer.onUserDeleted({ userId: 'user-1' });

    expect(links.forgetMember).toHaveBeenCalledWith('user-1');
    expect(facts.forgetCustomer).not.toHaveBeenCalled();
    expect(questions.deleteByUser).not.toHaveBeenCalled();
  });

  it('ignores a withdrawal event without a user id', async () => {
    const links = { forgetMember: jest.fn() };
    const consumer = new UserDeletionEventsConsumer({} as never, {} as never, links as never);

    await consumer.onUserDeleted({ userId: '' });

    expect(links.forgetMember).not.toHaveBeenCalled();
  });
});
