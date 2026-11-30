import { Test } from '@nestjs/testing';
import { DbService } from '@app/db';
import { BadRequestError, ConflictError, NotFoundError } from '@app/shared';
import { DeliveryMessagePhraseManager } from './delivery-message-phrase.manager';

describe('DeliveryMessagePhraseManager', () => {
  const returning = jest.fn();
  const values = jest.fn(() => ({ onConflictDoNothing: () => ({ returning }) }));
  const from = jest.fn();
  const tx = {
    select: () => ({ from }),
    insert: () => ({ values }),
    delete: () => ({ where: () => ({ returning }) }),
  };
  let manager: DeliveryMessagePhraseManager;

  beforeEach(async () => {
    jest.clearAllMocks();
    from.mockResolvedValue([{ count: 3 }]);

    const module = await Test.createTestingModule({
      providers: [
        DeliveryMessagePhraseManager,
        { provide: DbService, useValue: { run: (fn: (trx: typeof tx) => unknown) => fn(tx) } },
      ],
    }).compile();

    manager = module.get(DeliveryMessagePhraseManager);
  });

  it('다듬은 문구를 만든 사람과 함께 넣는다', async () => {
    returning.mockResolvedValue([{ id: 'p-1', phrase: '문자' }]);

    await expect(manager.create(' 문자 ', 'user-1')).resolves.toEqual({ id: 'p-1', phrase: '문자' });
    expect(values).toHaveBeenCalledWith({ phrase: '문자', createdBy: 'user-1' });
  });

  it('맞지 않는 문구는 넣지 않는다', async () => {
    await expect(manager.create('1234', null)).rejects.toThrow(BadRequestError);
    expect(values).not.toHaveBeenCalled();
  });

  it('30개가 있으면 더 넣지 않는다', async () => {
    from.mockResolvedValue([{ count: 30 }]);

    await expect(manager.create('문자', null)).rejects.toThrow(
      new BadRequestError('강조 문구는 30개까지 넣을 수 있습니다.'),
    );
    expect(values).not.toHaveBeenCalled();
  });

  it('동시에 넣은 것까지 같은 문구가 있으면 충돌이다', async () => {
    returning.mockResolvedValue([]);

    await expect(manager.create('문자', null)).rejects.toThrow(new ConflictError('이미 있는 문구입니다.'));
  });

  it('없는 문구를 지우면 없음을 알린다', async () => {
    returning.mockResolvedValueOnce([{ id: 'p-1' }]).mockResolvedValueOnce([]);

    await expect(manager.remove('p-1')).resolves.toBeUndefined();
    await expect(manager.remove('p-1')).rejects.toThrow(NotFoundError);
  });
});
