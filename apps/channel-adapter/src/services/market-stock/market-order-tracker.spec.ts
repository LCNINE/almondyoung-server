import { Logger } from '@nestjs/common';
import type { MarketStockLine } from '../order-collection/channel-order-source.interface';
import { MarketOrderTracker } from './market-order-tracker';
import type { UnsettledLine } from './market-stock.repository';
import { InMemoryMarketStock } from './testing/in-memory-market-stock';

const line = (channelItemId: string, unsettledQuantity: number, rest: Partial<MarketStockLine> = {}) => ({
  channelItemId,
  unsettledQuantity,
  ...rest,
});

/** 이미 본 사실을 기억하는 저장소(`PollingChangeHashService`) 중 추적기가 쓰는 만큼. */
function makeHashes() {
  const stored = new Map<string, string>();
  const keyOf = (...parts: string[]) => parts.join('|');
  return {
    computeHash: (content: unknown) => JSON.stringify(content),
    getStoredHash: async (source: string, type: string, id: string) => stored.get(keyOf(source, type, id)) ?? null,
    upsert: async (source: string, type: string, id: string, hash: string) =>
      void stored.set(keyOf(source, type, id), hash),
  };
}

function setup(options: { collected?: boolean; recorded?: UnsettledLine[]; lookup?: jest.Mock } = {}) {
  const mappings = new Map(options.collected ? [['coupang:o1', true]] : []);
  const store = new InMemoryMarketStock(mappings);
  if (options.recorded) store.lines.set('o1', options.recorded);
  const lookup = options.lookup ?? jest.fn();
  const tracker = new MarketOrderTracker(store as any, { lookup } as any, makeHashes() as any);
  const observe = (...lines: MarketStockLine[]) => tracker.observe('coupang', [{ externalOrderId: 'o1', lines }]);
  return { tracker, store, mappings, lookup, observe };
}

describe('MarketOrderTracker.observe', () => {
  it('아직 수집하지 않은 주문을 처음 보면 줄을 남기고 그 상품을 다시 보내게 한다', async () => {
    const { store, observe } = setup();

    await observe(line('a', 2));

    expect(store.lines.get('o1')).toEqual([{ channelItemId: 'a', quantity: 2 }]);
    expect([...store.resend]).toEqual(['a']);
  });

  it('수집했지만 core 가 아직 모를 수 있는 주문은 남긴 줄을 새 수량으로 바꾼다', async () => {
    const { store, observe } = setup({ collected: true, recorded: [{ channelItemId: 'a', quantity: 3 }] });

    await observe(line('a', 1));

    expect(store.lines.get('o1')).toEqual([{ channelItemId: 'a', quantity: 1 }]);
  });

  it('이미 core 에 들어간 주문은 다시 남기지 않는다 — 쿠팡은 같은 주문을 매 주기 다시 읽는다', async () => {
    const { store, observe } = setup({ collected: true });

    await observe(line('a', 2));

    expect(store.lines.size).toBe(0);
    expect(store.resend.size).toBe(0);
  });

  it('취소로 끝나면 줄을 지우고 그 상품을 다시 보내게 한다 — 마켓이 재고를 스스로 되돌렸다', async () => {
    const { store, observe } = setup({ recorded: [{ channelItemId: 'a', quantity: 2 }] });

    await observe(line('a', 0));

    expect(store.lines.size).toBe(0);
    expect([...store.resend]).toEqual(['a']);
  });

  it('줄 없이 끝난 주문도 남긴 줄을 지운다', async () => {
    const { store, observe } = setup({ recorded: [{ channelItemId: 'a', quantity: 2 }] });

    await observe();

    expect(store.lines.size).toBe(0);
    expect([...store.resend]).toEqual(['a']);
  });

  it('처음 봤을 때 이미 취소돼 있으면 그 상품을 한 번만 다시 보내게 한다', async () => {
    const { store, observe } = setup();

    await observe(line('a', 0));
    expect(store.lines.size).toBe(0);
    expect([...store.resend]).toEqual(['a']);

    // 같은 주문을 여러 주기 다시 읽는다 — 매번 표시하면 5분마다 다시 보낸다.
    store.resend.clear();
    await observe(line('a', 0));
    expect(store.resend.size).toBe(0);
  });

  it('처음 봤을 때 일부 상품만 취소돼 있으면 그 상품도 다시 보내게 한다', async () => {
    const { store, observe } = setup();

    await observe(line('a', 2), line('b', 0));

    expect(store.lines.get('o1')).toEqual([{ channelItemId: 'a', quantity: 2 }]);
    expect([...store.resend].sort()).toEqual(['a', 'b']);
  });

  it('다시 보낼 표시에 실패하면 취소를 본 것으로 치지 않는다', async () => {
    const { store, observe } = setup();
    jest.spyOn(store, 'requestResend').mockRejectedValueOnce(new Error('db down'));

    await expect(observe(line('a', 0))).rejects.toThrow('db down');
    await observe(line('a', 0));

    expect([...store.resend]).toEqual(['a']);
  });

  it('일부만 취소되면 수량이 바뀐 상품만 다시 보내게 한다', async () => {
    const { store, observe } = setup({
      recorded: [
        { channelItemId: 'a', quantity: 3 },
        { channelItemId: 'b', quantity: 1 },
      ],
    });

    await observe(line('a', 2), line('b', 1));

    expect([...store.resend]).toEqual(['a']);
  });

  it('같은 상품이 두 줄이면 합쳐서 남긴다', async () => {
    const { store, observe } = setup();

    await observe(line('a', 2), line('a', 1));

    expect(store.lines.get('o1')).toEqual([{ channelItemId: 'a', quantity: 3 }]);
  });

  describe('쿠팡 상품준비중 주문', () => {
    it('우리가 수집해 넘긴 주문이면 core 가 알 때까지 줄을 둔다', async () => {
      const recorded = [{ channelItemId: 'a', quantity: 2 }];
      const { store, observe } = setup({ collected: true, recorded });

      await observe(line('a', 2, { onlyIfCollected: true }));

      expect(store.lines.get('o1')).toEqual(recorded);
      expect(store.resend.size).toBe(0);
    });

    it('셀메이트가 가져간 주문은 남기지 않는다', async () => {
      const { store, observe } = setup();

      await observe(line('a', 2, { onlyIfCollected: true }));

      expect(store.lines.size).toBe(0);
    });

    it('격리해 둔 주문을 셀메이트가 가져가면 줄을 지운다', async () => {
      const { store, observe } = setup({ recorded: [{ channelItemId: 'a', quantity: 2 }] });

      await observe(line('a', 2, { onlyIfCollected: true }));

      expect(store.lines.size).toBe(0);
    });
  });

  it('원상품번호는 주문을 남기는지와 상관없이 기억한다', async () => {
    const { store, observe } = setup({ collected: true });

    await observe(line('a', 0, { parentProductId: 'p1' }), line('b', 1));

    expect([...store.parents]).toEqual([['a', 'p1']]);
  });

  it('줄을 쓰기 전에 다시 보낼 표시부터 남긴다 — 반대면 표시가 실패했을 때 다음 주기가 변화를 못 본다', async () => {
    const { store, observe } = setup();
    jest.spyOn(store, 'requestResend').mockRejectedValue(new Error('db down'));

    await expect(observe(line('a', 2))).rejects.toThrow('db down');

    expect(store.lines.size).toBe(0);
  });
});

describe('MarketOrderTracker.observe — 채널에서 이미 처리된 주문', () => {
  const recorded = [{ channelItemId: 'a', quantity: 2 }];
  const warnings = () => jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);

  afterEach(() => jest.restoreAllMocks());

  it('수집하지 않은 주문이 상품준비중으로 보여 줄이 사라지면 번호를 경고한다', async () => {
    const warn = warnings();
    const { store, observe } = setup({ recorded });

    await observe(line('a', 2, { onlyIfCollected: true }));

    expect(store.lines.size).toBe(0);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('core 재고를 손으로 맞춘다: o1'));
  });

  it('취소로 줄이 0 이 된 주문은 경고하지 않는다', async () => {
    const warn = warnings();
    const { store, observe } = setup({ recorded });

    await observe(line('a', 0, { onlyIfCollected: true }));

    expect(store.lines.size).toBe(0);
    expect(warn).not.toHaveBeenCalled();
  });
});

describe('MarketOrderTracker.requestResend', () => {
  it('새 변화가 나간 주문의 상품만 표시한다 — 취소돼 0 이 된 줄도 포함한다', async () => {
    const { tracker, store } = setup();

    await tracker.requestResend(
      'coupang',
      [
        { externalOrderId: 'o1', lines: [line('a', 0), line('b', 1)] },
        { externalOrderId: 'o2', lines: [line('c', 1)] },
      ],
      new Set(['o1']),
    );

    expect([...store.resend]).toEqual(['a', 'b']);
  });
});

describe('MarketOrderTracker.settleKnown', () => {
  const answer = (known: Record<string, boolean>) =>
    jest
      .fn()
      .mockResolvedValue(
        new Map(
          Object.entries(known).map(([externalOrderId, exists]) => [
            externalOrderId,
            { externalOrderId, salesOrder: exists ? { status: 'confirmed' } : null, openEventFailure: false },
          ]),
        ),
      );

  it('core 에 판매주문이 생긴 주문의 줄만 지운다', async () => {
    const { tracker, store, lookup } = setup({ lookup: answer({ o1: true, o2: false }) });
    store.lines.set('o1', [{ channelItemId: 'a', quantity: 1 }]);
    store.lines.set('o2', [{ channelItemId: 'a', quantity: 1 }]);

    await tracker.settleKnown('coupang');

    expect(lookup).toHaveBeenCalledWith('coupang', [{ externalOrderId: 'o1' }, { externalOrderId: 'o2' }]);
    expect([...store.lines.keys()]).toEqual(['o2']);
  });

  it('core 조회가 실패하면 던지고 아무것도 지우지 않는다', async () => {
    const { tracker, store } = setup({
      recorded: [{ channelItemId: 'a', quantity: 1 }],
      lookup: jest.fn().mockRejectedValue(new Error('core down')),
    });

    await expect(tracker.settleKnown('coupang')).rejects.toThrow('core down');

    expect(store.lines.size).toBe(1);
  });
});

describe('MarketOrderTracker.settleVanished', () => {
  const held = [{ channelItemId: 'a', quantity: 2 }];
  /** 상품준비중을 지난 쿠팡 주문의 단건 조회 — 결제완료 상자가 없어 줄마다 `onlyIfCollected` 다. */
  const departed = async (externalOrderId: string) => ({
    externalOrderId,
    lines: [line('a', 2, { onlyIfCollected: true })],
  });

  function holding(orderIds: string[], options: { collected?: boolean } = {}) {
    const context = setup(options);
    for (const id of orderIds) context.store.lines.set(id, held);
    return context;
  }

  it('밖에서 출고된 주문의 줄을 지우고 그 상품을 다시 보내게 한다', async () => {
    const { tracker, store } = holding(['o1']);

    const result = await tracker.settleVanished('coupang', new Set(), departed);

    expect(store.lines.size).toBe(0);
    expect([...store.resend]).toEqual(['a']);
    expect(result).toEqual({ released: ['o1'], failed: [] });
  });

  it('아직 결제완료인 주문은 계속 뺀다', async () => {
    const { tracker, store } = holding(['o1']);
    const read = jest.fn(async (externalOrderId: string) => ({ externalOrderId, lines: [line('a', 2)] }));

    const result = await tracker.settleVanished('coupang', new Set(), read);

    expect(read).toHaveBeenCalledWith('o1');
    expect(store.lines.get('o1')).toEqual(held);
    expect(result.released).toEqual([]);
  });

  it('채널이 내용을 돌려주지 않는 주문은 지운다', async () => {
    const { tracker, store } = holding(['o1']);

    const result = await tracker.settleVanished('coupang', new Set(), async (externalOrderId) => ({
      externalOrderId,
      lines: [],
    }));

    expect(store.lines.size).toBe(0);
    expect(result.released).toEqual(['o1']);
  });

  it('이번 주기에 본 주문과 이미 수집한 주문은 조회하지 않는다', async () => {
    const { tracker, store } = holding(['o1', 'o2'], { collected: true });
    const read = jest.fn(departed);

    await tracker.settleVanished('coupang', new Set(['o2']), read);

    expect(read).not.toHaveBeenCalled();
    expect(store.lines.size).toBe(2);
  });

  it('조회에 실패한 주문은 계속 빼고 다음 주문을 본다', async () => {
    const { tracker, store } = holding(['o1', 'o2']);
    const read = jest.fn(departed).mockRejectedValueOnce(new Error('coupang 500'));

    const result = await tracker.settleVanished('coupang', new Set(), read);

    expect([...store.lines.keys()]).toEqual(['o1']);
    expect(result).toEqual({ released: ['o2'], failed: [{ externalOrderId: 'o1', error: 'coupang 500' }] });
  });

  it('한 번에 5건까지만 조회하고, 남은 주문은 다음 호출이 이어서 본다', async () => {
    const ids = ['o1', 'o2', 'o3', 'o4', 'o5', 'o6', 'o7'];
    const { tracker, store } = holding(ids);
    const read = jest.fn(departed);

    const first = await tracker.settleVanished('coupang', new Set(), read);

    expect(read.mock.calls.length).toBeLessThanOrEqual(5);

    const second = await tracker.settleVanished('coupang', new Set(), read);

    expect([...first.released, ...second.released]).toEqual(ids);
    expect(store.lines.size).toBe(0);
  });

  it('3번 실패하면 그만둔다', async () => {
    const { tracker, store } = holding(['o1', 'o2', 'o3', 'o4', 'o5']);
    const read = jest.fn().mockRejectedValue(new Error('coupang 500'));

    const result = await tracker.settleVanished('coupang', new Set(), read);

    expect(read).toHaveBeenCalledTimes(3);
    expect(result.failed).toHaveLength(3);
    expect(store.lines.size).toBe(5);
  });

  it('늘 실패하는 주문 셋이 뒤를 막지 않는다 — 다음 호출은 마지막 실패 다음부터 본다', async () => {
    const { tracker, store } = holding(['o4', 'o3', 'o2', 'o1']);
    const read = jest.fn(async (externalOrderId: string) => {
      if (externalOrderId !== 'o4') throw new Error('coupang 500');
      return departed(externalOrderId);
    });

    await tracker.settleVanished('coupang', new Set(), read);
    const second = await tracker.settleVanished('coupang', new Set(), read);

    expect(second.released).toEqual(['o4']);
    expect([...store.lines.keys()].sort()).toEqual(['o1', 'o2', 'o3']);
  });

  it('줄을 지우다 난 DB 오류는 밖으로 나온다', async () => {
    const { tracker, store } = holding(['o1']);
    jest.spyOn(store, 'requestResend').mockRejectedValue(new Error('db down'));

    await expect(tracker.settleVanished('coupang', new Set(), departed)).rejects.toThrow('db down');
  });

  it('확인한 뒤 줄을 지우기 전에 수집된 주문은 줄이 남고 `released` 에 없다', async () => {
    const { tracker, store, mappings } = holding(['o1']);

    const result = await tracker.settleVanished('coupang', new Set(), async (externalOrderId) => {
      mappings.set('coupang:o1', true);
      return departed(externalOrderId);
    });

    expect(store.lines.get('o1')).toEqual(held);
    expect(result.released).toEqual([]);
  });
});
