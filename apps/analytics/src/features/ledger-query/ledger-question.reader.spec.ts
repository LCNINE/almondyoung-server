import { NotFoundError } from '@app/shared';
import { LEDGER_QUESTION_LIST_LIMIT, LedgerQuestionReader } from './ledger-question.reader';
import type { LedgerQuestionRepository } from './read-model/ledger-question.repository';

const spec = { entity: 'customer', values: [{ name: 'total', expr: 'sum(amount)' }], shape: 'number' };
const id = '7d3f2c1e-0000-4000-8000-000000000001';

function makeReader(found: Awaited<ReturnType<LedgerQuestionRepository['findOwned']>> = null) {
  const listOk = jest.fn().mockResolvedValue([
    { id, question: '100만원 이상 쓴 고객 수', spec, createdAt: new Date('2026-12-21T01:02:03.000Z') },
  ]);
  const findOwned = jest.fn().mockResolvedValue(found);
  const reader = new LedgerQuestionReader({ listOk, findOwned } as unknown as LedgerQuestionRepository);
  return { reader, listOk, findOwned };
}

describe('LedgerQuestionReader', () => {
  it('목록은 내 것을 한도만큼 읽어 { id, question, spec, createdAt(ISO) } 로 바꾼다', async () => {
    const { reader, listOk } = makeReader();
    await expect(reader.list('user-1')).resolves.toEqual([
      { id, question: '100만원 이상 쓴 고객 수', spec, createdAt: '2026-12-21T01:02:03.000Z' },
    ]);
    expect(listOk).toHaveBeenCalledWith('user-1', LEDGER_QUESTION_LIST_LIMIT);
  });

  it('하나 읽기는 부른 사람의 것으로만 찾는다', async () => {
    const row = { id, question: '못 담는 질문', status: 'cannot' as const, spec: null, detail: '장부에 없습니다' };
    const { reader, findOwned } = makeReader(row);
    await expect(reader.get('user-1', id)).resolves.toEqual(row);
    expect(findOwned).toHaveBeenCalledWith('user-1', id);
  });

  it('없거나 남의 것이면 NotFoundError — 어느 쪽인지 말하지 않는다', async () => {
    const { reader } = makeReader(null);
    await expect(reader.get('user-1', id)).rejects.toBeInstanceOf(NotFoundError);
  });

  it('사용자 id 가 없으면 읽지 않고 던진다', async () => {
    const { reader, listOk, findOwned } = makeReader();
    await expect(reader.list(undefined)).rejects.toThrow('사용자 id');
    await expect(reader.get(undefined, id)).rejects.toThrow('사용자 id');
    expect(listOk).not.toHaveBeenCalled();
    expect(findOwned).not.toHaveBeenCalled();
  });
});
