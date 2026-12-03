import type {
  ConsolidationBoardGroup,
  ConsolidationBoardShipment,
} from '@/lib/types/dto/fulfillment';
import {
  BOARD_EMPTY_TEXT,
  DEFAULT_MERGE_REASON,
  boardFooterText,
  boardRowAction,
  buildBoardRequest,
  defaultWarehouseId,
  filterBoardGroups,
  groupOrderNos,
  groupsOnDate,
  isBulkSelectable,
  localDateKey,
  mergeFailureMessage,
  planAutoMerge,
  planCountText,
  type AutoMergePlan,
  pickableForMerge,
  replaceResult,
  retryUnconfirmed,
  runBulkMerge,
  type BulkResult,
  shipmentBadge,
  summarizeBulk,
} from './board-model';

const shipment = (
  shipmentId: string,
  overrides: Partial<ConsolidationBoardShipment> = {}
): ConsolidationBoardShipment => ({
  shipmentId,
  status: 'draft',
  salesOrderNos: [`SO-${shipmentId}`],
  itemSummary: '상품',
  totalQty: 1,
  batchId: null,
  waybillTrackingNo: null,
  manifestVersion: 2,
  reservationVersion: 3,
  createdAt: '2026-11-02T00:00:00Z',
  orderedAt: '2026-11-02T06:12:00Z',
  salesChannels: ['아몬드영'],
  ...overrides,
});

const group = (
  key: string,
  shipments: ConsolidationBoardShipment[],
  overrides: Partial<ConsolidationBoardGroup> = {}
): ConsolidationBoardGroup => ({
  key,
  recipientSnapshot: {},
  memoDiffers: false,
  canMergeNow: true,
  shipments,
  ...overrides,
});

describe('boardRowAction', () => {
  it('merges when every shipment is a bare draft', () => {
    expect(boardRowAction(group('g', [shipment('a'), shipment('b')]))).toBe(
      'merge'
    );
  });

  it('unwinds when any shipment has a waybill, a batch, or is not a draft', () => {
    expect(
      boardRowAction(
        group('g', [shipment('a'), shipment('b', { waybillTrackingNo: '1' })])
      )
    ).toBe('unwind_merge');
    expect(boardRowAction(group('g', [shipment('a', { batchId: 'bt' })]))).toBe(
      'unwind_merge'
    );
    expect(
      boardRowAction(group('g', [shipment('a', { status: 'planned' })]))
    ).toBe('unwind_merge');
  });
});

describe('isBulkSelectable', () => {
  it('allows only same-memo groups that merge right away', () => {
    expect(isBulkSelectable(group('g', [shipment('a'), shipment('b')]))).toBe(
      true
    );
  });

  it('blocks groups with a waybill', () => {
    expect(
      isBulkSelectable(
        group('g', [shipment('a'), shipment('b', { waybillTrackingNo: '1' })])
      )
    ).toBe(false);
  });

  it('blocks groups whose memos differ', () => {
    expect(
      isBulkSelectable(
        group('g', [shipment('a'), shipment('b')], { memoDiffers: true })
      )
    ).toBe(false);
  });
});

describe('buildBoardRequest', () => {
  it('sends every shipment with its versions and takes the recipient from the first', () => {
    const request = buildBoardRequest(
      group('g', [shipment('a'), shipment('b'), shipment('c')]),
      DEFAULT_MERGE_REASON
    );

    expect(request).toEqual({
      sources: ['a', 'b', 'c'].map((shipmentId) => ({
        shipmentId,
        expectedManifestVersion: 2,
        expectedReservationVersion: 3,
      })),
      recipientSourceShipmentId: 'a',
      reason: '같은 주소 주문을 합침',
      reasonCode: 'same_address',
    });
  });
});

describe('shipmentBadge', () => {
  it('marks a bare draft as mergeable and the rest as amber', () => {
    expect(shipmentBadge(shipment('a'))).toEqual({
      label: '바로 합칠 수 있음',
      tone: 'ok',
    });
    expect(shipmentBadge(shipment('a', { waybillTrackingNo: '1' }))).toEqual({
      label: '송장 발급됨',
      tone: 'warn',
    });
    expect(shipmentBadge(shipment('a', { batchId: 'b' }))).toEqual({
      label: '창고에서 작업 중',
      tone: 'warn',
    });
  });
});

describe('defaultWarehouseId', () => {
  it('prefers Bucheon and falls back to the first warehouse', () => {
    const list = [
      { id: 'w1', name: '인천 창고' },
      { id: 'w2', name: '부천 물류창고' },
    ];

    expect(defaultWarehouseId(list)).toBe('w2');
    expect(defaultWarehouseId([list[0]])).toBe('w1');
    expect(defaultWarehouseId([])).toBe('');
  });
});

describe('filterBoardGroups', () => {
  const now = new Date(2026, 10, 2, 12, 0, 0);
  const today = new Date(2026, 10, 2, 9, 0, 0).toISOString();
  const old = new Date(2026, 9, 1, 9, 0, 0).toISOString();
  const fresh = group('fresh', [
    shipment('a', { orderedAt: today }),
    shipment('b', { orderedAt: today }),
  ]);
  const stale = group('stale', [
    shipment('c', { orderedAt: old, waybillTrackingNo: '1' }),
    shipment('d', { orderedAt: old }),
  ]);

  it('returns everything without filters', () => {
    expect(
      filterBoardGroups(
        [fresh, stale],
        { todayOnly: false, beforeWaybillOnly: false },
        now
      )
    ).toHaveLength(2);
  });

  it('keeps today orders and waybill-free groups', () => {
    expect(
      filterBoardGroups(
        [fresh, stale],
        { todayOnly: true, beforeWaybillOnly: false },
        now
      ).map((g) => g.key)
    ).toEqual(['fresh']);
    expect(
      filterBoardGroups(
        [fresh, stale],
        { todayOnly: false, beforeWaybillOnly: true },
        now
      ).map((g) => g.key)
    ).toEqual(['fresh']);
  });
});

describe('texts', () => {
  it('has an empty message in haeyo style', () => {
    expect(BOARD_EMPTY_TEXT).toBe('지금 합칠 수 있는 주문이 없어요.');
  });

  it('counts groups and orders in the footer', () => {
    const pairs = [
      group('x', [shipment('a'), shipment('b')]),
      group('y', [shipment('c'), shipment('d')]),
    ];

    expect(boardFooterText(pairs)).toBe('2쌍 · 주문 4건');
    expect(
      boardFooterText([
        group('z', [shipment('a'), shipment('b'), shipment('c')]),
      ])
    ).toBe('1묶음 · 주문 3건');
  });

  it('같은 주문을 나눈 상자는 상자 수량으로 구분한다', () => {
    const split = group('s', [
      shipment('a', {
        salesOrderNos: ['SO-1'],
        split: { boxQty: 2, orderQty: 5, boxNo: 1, boxCount: 2 },
      }),
      shipment('b', {
        salesOrderNos: ['SO-1'],
        split: { boxQty: 3, orderQty: 5, boxNo: 2, boxCount: 2 },
      }),
    ]);

    expect(groupOrderNos(split)).toBe(
      '#SO-1 상자 1/2(2개), #SO-1 상자 2/2(3개)'
    );
    expect(groupOrderNos(group('x', [shipment('a'), shipment('b')]))).toBe(
      '#SO-a, #SO-b'
    );
  });
});

const BULK_BASE = {
  orderNos: '',
  items: null,
  progressShipmentId: 'a',
  warehouseId: 'wh-1',
};

const networkError = () => Object.assign(new Error('Network Error'), {});

const serverReject = (status: number) =>
  Object.assign(new Error('reject'), { response: { status, data: {} } });

describe('runBulkMerge', () => {
  const groups = [
    group('x', [shipment('a'), shipment('b')]),
    group('y', [shipment('c'), shipment('d')]),
    group('z', [shipment('e'), shipment('f')]),
  ];

  it('keeps going after a failure and classifies each group', async () => {
    const send = jest
      .fn()
      .mockResolvedValueOnce({ operationStatus: 'completed' })
      .mockRejectedValueOnce(serverReject(409))
      .mockRejectedValueOnce(networkError());

    const results = await runBulkMerge(groups, 'wh-1', send, () => '막혔어요');

    expect(send).toHaveBeenCalledTimes(3);
    expect(send.mock.calls[1][0].data.recipientSourceShipmentId).toBe('c');
    expect(results.map((result) => [result.key, result.status])).toEqual([
      ['x', 'done'],
      ['y', 'failed'],
      ['z', 'unconfirmed'],
    ]);
    expect(results[1].message).toBe('막혔어요');
    expect(results[2].message).toBe('확인이 필요해요');
    expect(results[0].orderNos).toBe('#SO-a, #SO-b');
  });

  it('treats a 5xx without a verdict as unconfirmed', async () => {
    const send = jest.fn().mockRejectedValue(serverReject(502));

    const [result] = await runBulkMerge([groups[0]], 'wh-1', send, () => 'x');

    expect(result.status).toBe('unconfirmed');
  });

  it('retries an unconfirmed group with the same command and key', async () => {
    const send = jest
      .fn()
      .mockRejectedValueOnce(networkError())
      .mockResolvedValueOnce({ operationStatus: 'completed' });

    const [first] = await runBulkMerge([groups[0]], 'wh-1', send, () => 'x');
    const second = await retryUnconfirmed(first, send, () => 'x');

    expect(second.status).toBe('done');
    expect(send.mock.calls[1][0]).toBe(send.mock.calls[0][0]);
    expect(send.mock.calls[1][0].idempotencyKey).toBe(
      first.command.idempotencyKey
    );
  });

  it('keeps the key when a retry is still unconfirmed', async () => {
    const send = jest.fn().mockRejectedValue(networkError());

    const [first] = await runBulkMerge([groups[0]], 'wh-1', send, () => 'x');
    const second = await retryUnconfirmed(first, send, () => 'x');

    expect(second.status).toBe('unconfirmed');
    expect(second.command.idempotencyKey).toBe(first.command.idempotencyKey);
  });

  it('keeps the new box and its items so the result can lead to preparation', async () => {
    const send = jest.fn().mockResolvedValueOnce({
      operationStatus: 'completed',
      targetShipmentId: 'merged',
      target: { shipmentId: 'merged', warehouseId: 'wh-2' },
    });
    const withItems = group('x', [
      shipment('a', { items: [{ skuId: 's1', name: '립밤', qty: 1 }] }),
      shipment('b', {
        items: [
          { skuId: 's1', name: '립밤', qty: 2 },
          { skuId: 's2', name: '핸드크림', qty: 1 },
        ],
      }),
    ]);

    const [result] = await runBulkMerge([withItems], 'wh-1', send, () => 'x');

    expect(result.outcome).toMatchObject({
      orderNos: '#SO-a, #SO-b',
      targetShipmentId: 'merged',
      warehouseId: 'wh-2',
      progressShipmentId: 'a',
    });
    expect(result.outcome?.items?.map((item) => [item.name, item.qty])).toEqual(
      [
        ['립밤', 3],
        ['핸드크림', 1],
      ]
    );
  });

  it('has no new box while the merge waits, and points progress at the first box', async () => {
    const send = jest.fn().mockResolvedValueOnce({
      operationStatus: 'pending',
      targetShipmentId: null,
    });

    const [result] = await runBulkMerge([groups[0]], 'wh-1', send, () => 'x');

    expect(result.status).toBe('done');
    expect(result.outcome).toMatchObject({
      targetShipmentId: null,
      warehouseId: 'wh-1',
      progressShipmentId: 'a',
    });
  });

  it('has no outcome when the request failed or is unconfirmed', async () => {
    const send = jest
      .fn()
      .mockRejectedValueOnce(serverReject(409))
      .mockRejectedValueOnce(networkError());

    const results = await runBulkMerge(
      groups.slice(0, 2),
      'wh-1',
      send,
      () => 'x'
    );

    expect(results.map((result) => result.outcome)).toEqual([null, null]);
  });

  it('replaces only the retried result', () => {
    const base = (key: string, status: BulkResult['status']): BulkResult => ({
      key,
      orderNos: '',
      status,
      message: '',
      command: { idempotencyKey: key, data: { sources: [], reason: '' } },
      outcome: null,
      base: BULK_BASE,
    });

    expect(
      replaceResult(
        [base('x', 'done'), base('y', 'unconfirmed')],
        base('y', 'done')
      ).map((result) => result.status)
    ).toEqual(['done', 'done']);
  });
});

describe('summarizeBulk', () => {
  const result = (status: BulkResult['status']): BulkResult => ({
    key: status,
    orderNos: '',
    status,
    message: '',
    command: { idempotencyKey: 'k', data: { sources: [], reason: '' } },
    outcome: null,
    base: BULK_BASE,
  });

  it('reports successes, failures, and unconfirmed groups', () => {
    expect(summarizeBulk([result('done')])).toBe('1건을 모두 합쳤어요.');
    expect(
      summarizeBulk([result('done'), result('failed'), result('unconfirmed')])
    ).toBe(
      '3건 중 1건을 합쳤어요. 1건은 실패했어요. 1건은 결과를 확인해야 해요.'
    );
  });
});

describe('pickableForMerge', () => {
  it('leaves out groups that still wait for confirmation', () => {
    const x = group('x', [shipment('a'), shipment('b')]);
    const y = group('y', [shipment('c'), shipment('d')]);
    const held: BulkResult = {
      key: 'y',
      orderNos: '',
      status: 'unconfirmed',
      message: '',
      command: { idempotencyKey: 'k', data: { sources: [], reason: '' } },
      outcome: null,
      base: BULK_BASE,
    };

    expect(
      pickableForMerge([x, y], ['x', 'y'], [held]).map((g) => g.key)
    ).toEqual(['x']);
    expect(
      pickableForMerge([x, y], ['x', 'y'], [{ ...held, status: 'done' }]).map(
        (g) => g.key
      )
    ).toEqual(['x', 'y']);
  });
});

const unconfirmedResult = (key: string): BulkResult => ({
  key,
  orderNos: '',
  status: 'unconfirmed',
  message: '',
  command: { idempotencyKey: 'k', data: { sources: [], reason: '' } },
  outcome: null,
  base: BULK_BASE,
});

const planOf = (counts: {
  mergeable: number;
  manual: number;
  held: number;
}): AutoMergePlan => {
  const dummies = (n: number, prefix: string) =>
    Array.from({ length: n }, (_, i) =>
      group(`${prefix}${i}`, [shipment(`${prefix}${i}a`), shipment(`${prefix}${i}b`)])
    );

  return {
    mergeable: dummies(counts.mergeable, 'm'),
    manual: dummies(counts.manual, 'n'),
    heldCount: counts.held,
  };
};

const conflictError = (code: string, message: string) =>
  Object.assign(new Error(message), {
    response: { status: 409, data: { code, message } },
  });

describe('localDateKey', () => {
  it('formats the local date as YYYY-MM-DD', () => {
    expect(localDateKey(new Date(2026, 0, 5, 23, 59))).toBe('2026-01-05');
  });
});

describe('groupsOnDate', () => {
  it('상자 하나라도 고른 로컬 날짜 주문이면 묶음째 넣는다', () => {
    const old = shipment('o', {
      orderedAt: new Date(2026, 11, 1, 10).toISOString(),
    });
    const today = shipment('t', {
      orderedAt: new Date(2026, 11, 3, 0, 30).toISOString(),
    });
    const other = shipment('p', {
      orderedAt: new Date(2026, 11, 2, 23, 59).toISOString(),
    });

    expect(
      groupsOnDate(
        [group('g1', [old, today]), group('g2', [old, other])],
        '2026-12-03'
      ).map((g) => g.shipments.length)
    ).toEqual([2]);
  });

  it('skips shipments without an order date', () => {
    expect(
      groupsOnDate(
        [group('g', [shipment('a', { orderedAt: null })])],
        '2026-12-03'
      )
    ).toEqual([]);
  });
});

describe('planAutoMerge', () => {
  it('직접 확인·확인 필요를 빼고 센다', () => {
    const ok = group('ok', [shipment('a'), shipment('b')]);
    const memo = group('memo', [shipment('c'), shipment('d')], {
      memoDiffers: true,
    });
    const held = group('held', [shipment('e'), shipment('f')]);
    const plan = planAutoMerge([ok, memo, held], [unconfirmedResult('held')]);

    expect(plan.mergeable.map((g) => g.key)).toEqual(['ok']);
    expect(plan.manual.map((g) => g.key)).toEqual(['memo']);
    expect(plan.heldCount).toBe(1);
  });
});

describe('planCountText', () => {
  it.each([
    [
      { mergeable: 8, manual: 2, held: 0 },
      '12월 3일 주문이 든 묶음 8개를 묶습니다 · 직접 확인 2묶음은 제외',
    ],
    [
      { mergeable: 4, manual: 2, held: 1 },
      '12월 3일 주문이 든 묶음 4개를 묶습니다 · 확인 필요 1묶음, 직접 확인 2묶음은 제외',
    ],
    [
      { mergeable: 3, manual: 0, held: 0 },
      '12월 3일 주문이 든 묶음 3개를 묶습니다',
    ],
    [
      { mergeable: 0, manual: 2, held: 0 },
      '12월 3일 주문 중 바로 묶을 주문이 없습니다 · 직접 확인 2묶음',
    ],
    [
      { mergeable: 0, manual: 0, held: 0 },
      '12월 3일 주문 중 묶을 주문이 없습니다.',
    ],
  ])('%o', (counts, expected) => {
    expect(planCountText(planOf(counts), '2026-12-03')).toBe(expected);
  });
});

describe('runBulkMerge 진행', () => {
  it('묶음마다 onProgress(끝난 수, 전체)를 부른다', async () => {
    const progress: Array<[number, number]> = [];

    await runBulkMerge(
      [
        group('x', [shipment('a'), shipment('b')]),
        group('y', [shipment('c'), shipment('d')]),
      ],
      'wh-1',
      jest.fn().mockResolvedValue({ operationStatus: 'completed' }),
      String,
      (done, total) => progress.push([done, total])
    );

    expect(progress).toEqual([
      [1, 2],
      [2, 2],
    ]);
  });
});

describe('mergeFailureMessage', () => {
  it.each([
    [
      'SHIPMENT_STALE_MANIFEST_VERSION',
      '그사이 다른 작업으로 상자가 바뀌었어요. 묶음발송정리를 다시 눌러 주세요.',
    ],
    [
      'CONSOLIDATION_COMPONENT_CHANGED_RETRY',
      '그사이 다른 작업으로 상자가 바뀌었어요. 묶음발송정리를 다시 눌러 주세요.',
    ],
    [
      'SHIPMENT_STALE_RESERVATION_VERSION',
      '그사이 재고 확보 상태가 바뀌었어요. 묶음발송정리를 다시 눌러 주세요.',
    ],
  ])('%s', (code, expected) => {
    expect(
      mergeFailureMessage(
        conflictError(code, 'Shipment x manifest version changed')
      )
    ).toBe(expected);
  });

  it('모르는 코드의 영어 메시지는 꼬리로 붙이지 않는다', () => {
    expect(
      mergeFailureMessage(conflictError('SOMETHING_NEW', 'Shipment x is weird'))
    ).toBe('묶지 못했어요. 새로고침해 상자 상태를 확인한 뒤 다시 눌러 주세요.');
  });
});
