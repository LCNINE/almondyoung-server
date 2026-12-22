import { DbTx } from '../../schema/inventory.schema';
import { readUsualShelfCode, rememberInboundShelf } from './usual-shelf';

function fakeTx(selects: unknown[][]) {
  const next = () => Promise.resolve(selects.shift() ?? []);
  const where = () => Object.assign(next(), { limit: () => Promise.resolve([{ id: 'chosen' }]) });
  const query = { leftJoin: () => query, where };
  const update = jest.fn(() => ({
    set: () => ({ where: () => ({ returning: () => Promise.resolve([{ id: 'sku' }]) }) }),
  }));

  // 조회 순서만 흉내 낸다 — 조건 자체는 통합 스펙이 확인한다.
  return { tx: { select: () => ({ from: () => query }), update } as unknown as DbTx, update };
}

describe('rememberInboundShelf', () => {
  it('가져온 선반 글자가 다른 등록된 선반이면 기억하지 않는다', async () => {
    const { tx, update } = fakeTx([[{ positionCode: 'z-2-9' }], [{ id: 'imported', code: 'Z-02-09' }]]);

    expect(await rememberInboundShelf(tx, 'sku', 'chosen', 'warehouse')).toBe(false);
    expect(update).not.toHaveBeenCalled();
  });

  it.each([
    ['가져온 글자가 없으면', [[]]],
    ['가져온 글자가 등록된 선반이 아니면', [[{ positionCode: '옛 창고' }], []]],
    ['가져온 선반이 고른 선반이면', [[{ positionCode: 'Z-02-09' }], [{ id: 'chosen', code: 'Z-02-09' }]]],
  ])('%s 고른 선반을 기억한다', async (_label, selects) => {
    const { tx, update } = fakeTx(selects);

    expect(await rememberInboundShelf(tx, 'sku', 'CHOSEN', 'warehouse')).toBe(true);
    expect(update).toHaveBeenCalledTimes(1);
  });
});

describe('readUsualShelfCode', () => {
  it('정해진 선반 코드를 돌려주고, 없으면 null', async () => {
    expect(await readUsualShelfCode(fakeTx([[{ code: 'Z-02-09' }]]).tx, 'sku', 'warehouse')).toBe('Z-02-09');
    expect(await readUsualShelfCode(fakeTx([[{ code: null }]]).tx, 'sku', 'warehouse')).toBeNull();
    expect(await readUsualShelfCode(fakeTx([[]]).tx, 'sku', 'warehouse')).toBeNull();
  });
});
