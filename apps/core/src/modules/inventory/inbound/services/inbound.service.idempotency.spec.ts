import { withStockEventEdits } from '../../core/services/stock-event-edits';
import { InboundService } from './inbound.service';

jest.mock('../../core/services/stock-event-edits', () => ({ withStockEventEdits: jest.fn() }));

const SENTINEL = { sentinel: true };
const ACTOR = '10000000-0000-4000-8000-000000000001';

function build() {
  const withIdempotency = jest.fn().mockResolvedValue(SENTINEL);
  const idempotency = { withIdempotency } as never;
  // 나머지 의존성은 withIdempotency 모킹으로 본문이 실행되지 않으므로 도달하지 않음
  const svc = new InboundService({} as never, {} as never, {} as never, idempotency, {} as never);
  return { svc, withIdempotency };
}

const CASES: Array<{ method: keyof InboundService; endpoint: string; dto: Record<string, unknown> }> = [
  { method: 'simpleInbound', endpoint: 'inbound.simple', dto: { warehouseId: 'w', items: [], idempotencyKey: 'k' } },
  {
    method: 'simpleInboundFullscan',
    endpoint: 'inbound.simple-fullscan',
    dto: { warehouseId: 'w', items: [], idempotencyKey: 'k' },
  },
  { method: 'individualInbound', endpoint: 'inbound.individual', dto: { idempotencyKey: 'k' } },
  { method: 'putawayFromOrigin', endpoint: 'inbound.putaway', dto: { idempotencyKey: 'k' } },
  {
    method: 'putawayBatchFromOrigin',
    endpoint: 'inbound.putaway_batch',
    dto: { lines: [], toLocationId: 'l', idempotencyKey: 'k' },
  },
  { method: 'returnInbound', endpoint: 'inbound.return', dto: { idempotencyKey: 'k' } },
  { method: 'cancelInbound', endpoint: 'inbound.cancel', dto: { idempotencyKey: 'k' } },
];

describe('InboundService 멱등 래퍼 배선', () => {
  it.each(CASES)('$method → withIdempotency($endpoint, dto.idempotencyKey, dto)', async ({ method, endpoint, dto }) => {
    const { svc, withIdempotency } = build();
    // 배선 검증 목적의 동적 호출 — DTO 전체 형태는 통합 스펙에서 검증 (정당화 주석)
    const result = await (svc[method] as (d: unknown, tx?: unknown) => Promise<unknown>)(dto);
    const [calledEndpoint, key, body, , tx, options] = withIdempotency.mock.calls[0];
    expect([calledEndpoint, key, body, tx]).toEqual([endpoint, 'k', dto, undefined]);
    expect(options).toEqual(method === 'simpleInbound' ? { rememberRejection: true } : undefined);
    expect(result).toBe(SENTINEL);
  });
});

describe('InboundService v2 actor binding', () => {
  it('separates the v2 namespace and fingerprints authenticated actor', async () => {
    const { svc, withIdempotency } = build();
    const call = svc.simpleInbound.bind(svc) as (...args: unknown[]) => Promise<unknown>;
    await call({ contractVersion: 2, warehouseId: 'w', items: [], idempotencyKey: 'k' }, undefined, 'authenticated');
    expect(withIdempotency.mock.calls[0][0]).toBe('inbound.simple.v2');
    expect(withIdempotency.mock.calls[0][2]).toEqual({ actorId: 'authenticated', warehouseId: 'w', items: [] });
  });
});

describe('InboundService.listInboundStatus', () => {
  it('확정 수량은 받은 수에서 회송과 취소를 뺀 값이고, 0 이면 빠진다', async () => {
    const rows = [
      { lineId: 'partial', qtyReceived: 10, qtyReturned: 2, qtyCanceled: 3 },
      { lineId: 'canceled', qtyReceived: 10, qtyReturned: 0, qtyCanceled: 10 },
    ];
    const query = {
      from: () => query,
      leftJoin: () => query,
      where: () => query,
      orderBy: () => query,
      limit: () => query,
      offset: () => Promise.resolve(rows),
    };
    const svc = new InboundService(
      { db: { select: () => query } } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );

    await expect(svc.listInboundStatus({})).resolves.toEqual({
      total: 1,
      items: [{ lineId: 'partial', qtyReceived: 10, qtyReturned: 2, confirmedQty: 5 }],
    });
  });
});

describe('InboundService 취소 내역', () => {
  const buildCancel = (kernel: object, eventId: string | null = 'event') => {
    const order: string[] = [];
    const query = {
      from: () => query,
      where: () => query,
      limit: () => {
        order.push('read');

        return Promise.resolve(eventId === null ? [] : [{ eventId }]);
      },
    };
    const tx = { select: () => query };
    const withIdempotency = jest.fn(
      (_endpoint: string, _key: string, _body: unknown, handler: (trx: unknown) => unknown) => handler(tx),
    );

    jest.mocked(withStockEventEdits).mockImplementation((_tx, _input, fn) => {
      order.push('lock');

      return fn();
    });

    const svc = new InboundService(
      {} as never,
      {} as never,
      {} as never,
      { withIdempotency } as never,
      kernel as never,
    );

    return { svc, tx, order };
  };

  it.each([
    [{}, 'inbound.cancel:k'],
    [{ contractVersion: 2 }, 'inbound.cancel.v2:k'],
  ])('%j 입고 취소는 이벤트를 먼저 잠그고 원장 키를 커널에 넘긴다', async (version, eventKey) => {
    const cancelLine = jest.fn();
    const { svc, tx, order } = buildCancel({ cancelLine });
    cancelLine.mockImplementation(() => order.push('kernel'));

    await svc.cancelInbound({ lineId: 'line', quantity: 3, idempotencyKey: 'k', ...version }, undefined, 'actor');

    expect(withStockEventEdits).toHaveBeenLastCalledWith(
      tx,
      { eventIds: ['event'], work: '입고 취소', actorId: 'actor' },
      expect.any(Function),
    );
    expect(cancelLine).toHaveBeenCalledWith(
      { receiptLineId: 'line', quantity: 3, eventKey, expected: { source: 'direct' } },
      tx,
    );
    expect(order).toEqual(['read', 'lock', 'kernel']);
  });

  it('화면에서 본 마지막 수정을 보내면 수정 잠금에 넘긴다', async () => {
    const { svc } = buildCancel({ cancelLine: jest.fn() });

    await svc.cancelInbound({ lineId: 'line', quantity: 3, idempotencyKey: 'k', lastEditId: null });

    expect(jest.mocked(withStockEventEdits).mock.lastCall?.[1]).toMatchObject({ lastEditId: null });
  });

  it.each([
    [{}, '{"lineId":"line","quantity":3,"idempotencyKey":"k"}'],
    [{ lastEditId: undefined }, '{"lineId":"line","quantity":3,"idempotencyKey":"k"}'],
    [{ lastEditId: null }, '{"lineId":"line","quantity":3,"idempotencyKey":"k","lastEditId":null}'],
    [{ contractVersion: 2 as const }, '{"actorId":"actor","lineId":"line","quantity":3}'],
    [{ contractVersion: 2 as const, lastEditId: undefined }, '{"actorId":"actor","lineId":"line","quantity":3}'],
  ])('%j 를 더한 취소의 멱등 본문', async (extra, expected) => {
    const { svc, withIdempotency } = build();

    await svc.cancelInbound({ lineId: 'line', quantity: 3, idempotencyKey: 'k', ...extra }, undefined, 'actor');

    expect(JSON.stringify((withIdempotency.mock.calls[0] as unknown[])[2])).toBe(expected);
  });

  it.each([
    [{}, '{"lineId":"line","quantity":3,"idempotencyKey":"k"}'],
    [{ expectedWarehouseId: 'w' }, '{"lineId":"line","quantity":3,"idempotencyKey":"k","expectedWarehouseId":"w"}'],
    [{ contractVersion: 2 as const }, '{"actorId":"actor","lineId":"line","quantity":3}'],
  ])('%j 를 더한 취소와 회송은 본 창고를 보낸 때만 멱등 본문이 달라진다', async (extra, expected) => {
    for (const method of ['cancelInbound', 'returnInbound'] as const) {
      const { svc, withIdempotency } = build();

      await svc[method]({ lineId: 'line', quantity: 3, idempotencyKey: 'k', ...extra }, undefined, 'actor');

      expect(JSON.stringify((withIdempotency.mock.calls[0] as unknown[])[2])).toBe(expected);
    }
  });

  it('본 창고를 취소와 회송 커널에 넘긴다', async () => {
    const cancelLine = jest.fn<void, unknown[]>();
    const returnLine = jest.fn<void, unknown[]>();
    const { svc } = buildCancel({ cancelLine, returnLine });
    const dto = { lineId: 'line', quantity: 3, idempotencyKey: 'k', expectedWarehouseId: 'w' };

    await svc.cancelInbound(dto);
    await svc.returnInbound(dto);

    expect(cancelLine.mock.calls[0][0]).toMatchObject({ expectedWarehouseId: 'w' });
    expect(returnLine.mock.calls[0][0]).toMatchObject({ expectedWarehouseId: 'w' });
  });

  it('없는 입고 줄이면 거절은 커널이 한다', async () => {
    const cancelLine = jest.fn();
    const { svc } = buildCancel({ cancelLine }, null);

    await svc.cancelInbound({ lineId: 'line', quantity: 3, idempotencyKey: 'k' });

    expect(jest.mocked(withStockEventEdits).mock.lastCall?.[1]).toMatchObject({ eventIds: [] });
    expect(cancelLine).toHaveBeenCalled();
  });

  it('적치 취소는 적치 이벤트의 내역으로 남긴다', async () => {
    const cancelPutaway = jest.fn();
    const { svc, tx, order } = buildCancel({ cancelPutaway });
    cancelPutaway.mockImplementation(() => order.push('kernel'));

    await svc.cancelPutaway({ workLogId: 'log', idempotencyKey: 'k' }, undefined, ACTOR);

    expect(withStockEventEdits).toHaveBeenLastCalledWith(
      tx,
      { eventIds: ['event'], work: '적치 취소', actorId: ACTOR },
      expect.any(Function),
    );
    expect(cancelPutaway).toHaveBeenCalledWith({ workLogId: 'log', actorId: ACTOR }, tx);
    expect(order).toEqual(['read', 'lock', 'kernel']);
  });

  it('UUID 가 아닌 사람 id 는 적치 취소 기록에 넣지 않는다', async () => {
    const cancelPutaway = jest.fn();
    const { svc, tx } = buildCancel({ cancelPutaway });

    await svc.cancelPutaway({ workLogId: 'log', idempotencyKey: 'k' }, undefined, 'service-account');

    expect(cancelPutaway).toHaveBeenCalledWith({ workLogId: 'log', actorId: undefined }, tx);
  });
});
