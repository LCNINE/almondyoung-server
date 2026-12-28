import { InboundService } from './inbound.service';

const SENTINEL = { sentinel: true };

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

describe('InboundService.cancelInbound 원장 키', () => {
  it.each([
    [{}, 'inbound.cancel:k'],
    [{ contractVersion: 2 }, 'inbound.cancel.v2:k'],
  ])('%j 요청은 엔드포인트와 멱등 키로 만든 키를 커널에 넘긴다', async (version, eventKey) => {
    const withIdempotency = jest.fn(
      (_endpoint: string, _key: string, _body: unknown, handler: (tx: unknown) => unknown) => handler({}),
    );
    const cancelLine = jest.fn();
    const svc = new InboundService(
      {} as never,
      {} as never,
      {} as never,
      { withIdempotency } as never,
      { cancelLine } as never,
    );

    await svc.cancelInbound({ lineId: 'line', quantity: 3, idempotencyKey: 'k', ...version }, undefined, 'actor');

    expect(cancelLine).toHaveBeenCalledWith(
      { receiptLineId: 'line', quantity: 3, eventKey, expected: { source: 'direct' } },
      {},
    );
  });
});
