import { BadRequestError, ConflictError, ForbiddenError, NotFoundError } from '@app/shared';
import { withStockEventEdits } from '../core/services/stock-event-edits';
import { wmsTables } from '../schema/inventory.schema';
import type { StockEventListRowDto } from '../stock-projection/dto/stock-event-list.dto';
import type { EditStockEventDto } from './stock-event-edit.dto';
import { StockEventEditManager } from './stock-event-edit.manager';
import type { EditableStockEvent } from './stock-event-edit.reader';
import type { StockEventEditFacts } from './stock-event-edit.rules';

const EVENT = '10000000-0000-4000-8000-000000000001';
const LAST_EDIT = '20000000-0000-4000-8000-000000000001';
const ACTOR = '30000000-0000-4000-8000-000000000001';
const ALL = { operate: true, adjust: true, cost: true };
const HOLDING = { heldQty: 5, heldBy: [{ orderNo: 'A-1', quantity: 5 }] };

jest.mock('../core/services/stock-event-edits', () => ({
  EDITED_BY_OTHER_MESSAGE: jest.requireActual<typeof import('../core/services/stock-event-edits')>(
    '../core/services/stock-event-edits',
  ).EDITED_BY_OTHER_MESSAGE,
  withStockEventEdits: jest.fn((_tx: unknown, _input: unknown, fn: () => Promise<unknown>) => fn()),
}));

type Row = Partial<StockEventListRowDto>;

function receiptEvent(row: Row = {}, facts: Partial<StockEventEditFacts> = {}): EditableStockEvent {
  const shown = {
    id: EVENT,
    skuId: 'sku',
    warehouseId: 'old',
    supplierId: 'supplier',
    lineId: 'line',
    source: 'direct',
    quantity: 20,
    unitCost: 1200,
    memo: null,
    noteStatus: 'none',
    transitionType: 'RECEIVE',
    editable: true,
    ...row,
  } as StockEventListRowDto;

  return {
    row: shown,
    locationId: 'zone',
    inProgress: false,
    cancelableQty: 20,
    returnableQty: 20,
    facts: {
      kind: 'receipt',
      currentQty: Math.abs(shown.quantity),
      source: shown.source,
      hasLocation: true,
      canIncrease: true,
      putawayQty: 0,
      returnedQty: 0,
      putawayToday: false,
      removableQty: 20,
      heldQty: 0,
      heldBy: [],
      purchaseRemaining: null,
      ...facts,
    },
  };
}

const adjustmentEvent = (kind: 'adjust_up' | 'adjust_down', quantity: number, row: Row = {}) =>
  receiptEvent(
    {
      lineId: null,
      source: null,
      quantity,
      transitionType: kind === 'adjust_up' ? 'ADJUST_UP' : 'ADJUST_DOWN',
      ...row,
    },
    { kind },
  );

const readonlyEvent = (row: Row = {}) =>
  receiptEvent(
    { lineId: null, source: null, quantity: -4, transitionType: 'SHIP', editable: false, ...row },
    { kind: 'readonly' },
  );

function build(event: EditableStockEvent, options: { found?: boolean; lineMemo?: string | null } = {}) {
  const calls: { name: string; input: unknown }[] = [];
  const writes: { kind: string; values: unknown; set?: unknown }[] = [];
  const spy = (name: string) =>
    jest.fn((input: unknown) => {
      calls.push({ name, input });

      return Promise.resolve();
    });
  const kindOf = (table: unknown) => {
    if (table === wmsTables.stockEventNotes) return 'note';

    return table === wmsTables.stockEventDetails ? 'details' : 'line';
  };
  const lineLock = jest.fn<Promise<unknown>, [string]>(() =>
    Promise.resolve([{ memo: options.lineMemo === undefined ? event.row.memo : options.lineMemo }]),
  );
  const tx = {
    select: () => ({
      from: () => ({
        where: () => ({
          limit: () => Promise.resolve(options.found === false ? [] : [{ id: 'x' }]),
          for: lineLock,
        }),
      }),
    }),
    insert: (table: unknown) => ({
      values: (values: unknown) => {
        const write: (typeof writes)[number] = { kind: kindOf(table), values };
        writes.push(write);

        return Object.assign(Promise.resolve(), {
          onConflictDoUpdate: ({ set }: { set: unknown }) => {
            write.set = set;

            return Promise.resolve();
          },
        });
      },
    }),
    update: (table: unknown) => ({
      set: (values: unknown) => ({
        where: () => {
          writes.push({ kind: kindOf(table), values });

          return Promise.resolve();
        },
      }),
    }),
  };
  const done = new Map<string, unknown>();
  const withIdempotency = jest.fn(
    async (
      _endpoint: string,
      key: string,
      _body: unknown,
      handler: (tx: unknown) => Promise<unknown>,
      trx: unknown,
    ) => {
      if (!done.has(key)) {
        done.set(key, await handler(trx));
      }

      return done.get(key);
    },
  );
  const getDetail = jest.fn(() => Promise.resolve({ id: EVENT }));
  const manager = new StockEventEditManager(
    { run: (fn: (trx: unknown) => unknown, outer?: unknown) => fn(outer ?? tx) } as never,
    { load: () => Promise.resolve(event), getDetail } as never,
    { withIdempotency } as never,
    { adjustUp: spy('adjustUp'), adjustDown: spy('adjustDown') } as never,
    {
      increaseLine: spy('increaseLine'),
      cancelLine: spy('cancelLine'),
      lockLineMove: spy('lockLineMove'),
      moveLineWarehouse: spy('moveLineWarehouse'),
    } as never,
    {
      changeReceiptLineQuantity: spy('changeReceiptLineQuantity'),
      lockReceiptLineOrder: spy('lockReceiptLineOrder'),
    } as never,
  );
  const edit = (dto: Partial<EditStockEventDto>, permissions = ALL) =>
    manager.edit(EVENT, { idempotencyKey: 'key', lastEditId: LAST_EDIT, ...dto }, { permissions, actorId: ACTOR });

  return { edit, calls, writes, withIdempotency, getDetail, lineLock };
}

type Built = ReturnType<typeof build>;

async function expectRefused(
  built: Built,
  edited: Promise<unknown>,
  type: new (...args: never[]) => Error,
  text: string,
) {
  const error: unknown = await edited.catch((thrown: unknown) => thrown);

  expect(error).toBeInstanceOf(type);
  expect((error as Error).message).toBe(text);
  expect(built.calls).toEqual([]);
  expect(built.writes).toEqual([]);
}

describe('입고 수량', () => {
  it('20개를 13개로 고치면 7개를 취소한다', async () => {
    const built = build(receiptEvent());

    await built.edit({ quantity: 13 });

    expect(built.calls).toEqual([
      {
        name: 'cancelLine',
        input: {
          receiptLineId: 'line',
          quantity: 7,
          eventKey: 'stock_event.edit:key:quantity',
          expected: { source: 'direct' },
        },
      },
    ]);
    expect(built.writes).toEqual([]);
  });

  it('20개를 25개로 고치면 5개를 늘린다', async () => {
    const built = build(receiptEvent());

    await built.edit({ quantity: 25 });

    expect(built.calls).toEqual([
      { name: 'increaseLine', input: expect.objectContaining({ receiptLineId: 'line', quantity: 5 }) as unknown },
    ]);
  });

  it('발주 입고는 발주 쪽에 맡기고, 남은 3개를 넘기면 거절한다', async () => {
    const event = receiptEvent({ source: 'purchase_order' }, { purchaseRemaining: 3 });
    const built = build(event);

    await built.edit({ quantity: 23 });
    expect(built.calls).toEqual([
      {
        name: 'changeReceiptLineQuantity',
        input: { receiptLineId: 'line', delta: 3, eventKey: 'stock_event.edit:key:quantity' },
      },
    ]);

    const refused = build(event);
    await expectRefused(
      refused,
      refused.edit({ quantity: 24 }),
      ConflictError,
      '발주에 남은 수량은 3개예요. 넘는 수량은 직접 입고로 받아 주세요',
    );
  });

  it('작업 중인 주문이 잡은 수량보다 적게 줄일 수 없다', async () => {
    const built = build(receiptEvent({}, { ...HOLDING, removableQty: 15 }));

    await expectRefused(
      built,
      built.edit({ quantity: 4 }),
      ConflictError,
      '작업 중인 주문 A-1(5개)이 잡고 있어 5개보다 적게 줄일 수 없어요. 그 주문의 송장을 취소한 뒤 다시 해 주세요',
    );
  });

  it('선적 상자 입고는 수량도 창고도 거절한다', async () => {
    const built = build(receiptEvent({ source: 'inbound_shipment' }));

    await expectRefused(
      built,
      built.edit({ quantity: 19 }),
      ConflictError,
      '상자로 받은 입고라 수량을 바꿀 수 없어요.',
    );
    await expectRefused(
      built,
      built.edit({ idempotencyKey: 'other', warehouseId: 'new' }),
      ConflictError,
      '상자로 받은 입고라 창고를 바꿀 수 없어요.',
    );
  });
});

describe('재고 조정 수량', () => {
  it.each([
    ['+3 을 +5 로', 'adjust_up', 3, 5, 'adjustUp', 2],
    ['+3 을 +1 로', 'adjust_up', 3, 1, 'adjustDown', 2],
    ['-3 을 -1 로', 'adjust_down', -3, 1, 'adjustUp', 2],
    ['-3 을 -5 로', 'adjust_down', -3, 5, 'adjustDown', 2],
  ] as const)('%s 고친다', async (_name, kind, before, quantity, command, change) => {
    const built = build(adjustmentEvent(kind, before));

    await built.edit({ quantity });

    expect(built.calls).toEqual([
      {
        name: command,
        input: {
          skuId: 'sku',
          warehouseId: 'old',
          locationId: 'zone',
          quantity: change,
          reason: '재고 조정 수정',
          idempotencyKey: 'stock_event.edit:key:quantity',
          correctsEventId: EVENT,
        },
      },
    ]);
  });

  it('창고는 바꿀 수 없다', async () => {
    const built = build(adjustmentEvent('adjust_up', 3));

    await expectRefused(
      built,
      built.edit({ warehouseId: 'new' }),
      ConflictError,
      '재고 조정 기록은 창고를 바꿀 수 없어요.',
    );
  });
});

describe('창고', () => {
  it('줄이면서 옮기면 잠금, 수량, 창고 순서로 한다', async () => {
    const built = build(receiptEvent());

    await built.edit({ quantity: 13, warehouseId: 'NEW' });

    expect(built.calls.map(({ name }) => name)).toEqual(['lockLineMove', 'cancelLine', 'moveLineWarehouse']);
    expect(built.calls[0].input).toEqual({ receiptLineId: 'line', toWarehouseId: 'new', quantity: 13 });
    expect(built.calls[2].input).toEqual({
      receiptLineId: 'line',
      toWarehouseId: 'new',
      eventKey: 'stock_event.edit:key:warehouse',
    });
  });

  it('늘리면서 옮기면 창고를 먼저 옮기고 새 창고에서 늘린다', async () => {
    const built = build(receiptEvent());

    await built.edit({ quantity: 25, warehouseId: 'new' });

    expect(built.calls.map(({ name }) => name)).toEqual(['lockLineMove', 'moveLineWarehouse', 'increaseLine']);
    expect(built.calls[0].input).toEqual({ receiptLineId: 'line', toWarehouseId: 'new', quantity: 25 });
    expect(built.calls[2].input).toMatchObject({ quantity: 5 });
  });

  it('발주 입고는 발주를 입고 줄보다 먼저 잠근다', async () => {
    const built = build(receiptEvent({ source: 'purchase_order' }, { purchaseRemaining: 3 }));

    await built.edit({ quantity: 21, warehouseId: 'new' });

    expect(built.calls.map(({ name }) => name)).toEqual([
      'lockReceiptLineOrder',
      'lockLineMove',
      'moveLineWarehouse',
      'changeReceiptLineQuantity',
    ]);
  });

  it('없는 창고나 공급처는 404 이고 아무것도 바꾸지 않는다', async () => {
    const built = build(receiptEvent(), { found: false });

    await expectRefused(
      built,
      built.edit({ quantity: 13, warehouseId: 'new' }),
      NotFoundError,
      '창고를 찾을 수 없어요',
    );
    await expectRefused(
      built,
      built.edit({ idempotencyKey: 'other', supplierId: 'other' }),
      NotFoundError,
      '공급처를 찾을 수 없어요',
    );
  });
});

describe('충돌과 재시도', () => {
  it('화면에서 본 마지막 수정을 수정 잠금에 넘긴다', async () => {
    const built = build(receiptEvent());

    await built.edit({ quantity: 13 });

    expect(jest.mocked(withStockEventEdits).mock.lastCall?.[1]).toEqual({
      eventIds: [EVENT],
      work: '수정',
      actorId: ACTOR,
      lastEditId: LAST_EDIT,
    });
  });

  it.each([
    ['메모를 바꾸면', receiptEvent({ memo: '남의 메모' }), { memo: '내 메모', seenMemo: '눌림' }],
    ['남이 바꾼 메모를 완료하면', receiptEvent({ memo: '남의 메모' }), { noteStatus: 'done', seenMemo: '눌림' }],
    ['남이 지운 메모를 완료하면', receiptEvent(), { noteStatus: 'done', seenMemo: '눌림' }],
    [
      '남이 처리중으로 바꾼 기록의 메모를 바꾸면',
      receiptEvent({ memo: '눌림', noteStatus: 'in_progress' }),
      { memo: '내 메모', seenMemo: '눌림', seenNoteStatus: 'none' },
    ],
    [
      '남이 완료한 기록을 또 완료하면',
      receiptEvent({ noteStatus: 'done' }),
      { noteStatus: 'done', seenMemo: '눌림', seenNoteStatus: 'none' },
    ],
    ['입고가 아닌 기록도', readonlyEvent({ memo: '남의 메모' }), { memo: '내 메모', seenMemo: null }],
  ] as const)('%s 409 이고 아무것도 쓰지 않는다', async (_name, event, dto) => {
    const built = build(event);

    await expectRefused(
      built,
      built.edit(dto),
      ConflictError,
      '다른 사람이 먼저 고쳤어요. 새로 불러온 뒤 다시 해 주세요',
    );
  });

  it.each([{ memo: '내 메모' }, { noteStatus: 'done' }] as const)(
    '%j 를 저장하는 사이 물류앱이 메모를 바꾸면 줄을 잠그고 다시 읽어 409 다',
    async (dto) => {
      const built = build(receiptEvent({ memo: '눌림' }), { lineMemo: '물류앱 메모' });

      await expectRefused(
        built,
        built.edit({ ...dto, seenMemo: '눌림', seenNoteStatus: 'none' }),
        ConflictError,
        '다른 사람이 먼저 고쳤어요. 새로 불러온 뒤 다시 해 주세요',
      );
      expect(built.lineLock).toHaveBeenCalledWith('update');
    },
  );

  it('본 메모가 그대로면 저장하고, 빈 메모와 null 은 같은 것으로 본다', async () => {
    const built = build(receiptEvent({ memo: '  ' }));

    await built.edit({ memo: '내 메모', seenMemo: null, seenNoteStatus: 'none' });

    expect(built.writes).toEqual([{ kind: 'line', values: { memo: '내 메모' } }]);
  });

  it('메모와 처리여부를 안 바꾸거나 본 값을 안 보내면 견주지 않는다', async () => {
    const event = receiptEvent({ memo: '남의 메모', noteStatus: 'in_progress' });
    const quantity = build(event);
    const old = build(event);

    await quantity.edit({ quantity: 13, seenMemo: '눌림', seenNoteStatus: 'none' });
    await old.edit({ memo: '내 메모' });

    expect(quantity.calls).toHaveLength(1);
    expect(old.writes).toEqual([{ kind: 'line', values: { memo: '내 메모' } }]);
    expect(old.lineLock).not.toHaveBeenCalled();
  });

  it('같은 멱등 키는 한 번만 반영하고 응답은 다시 읽는다', async () => {
    const built = build(receiptEvent());

    await built.edit({ quantity: 13 });
    await built.edit({ quantity: 13 }, { ...ALL, cost: false });

    expect(built.calls).toHaveLength(1);
    expect(built.getDetail.mock.calls.map((call: unknown[]) => call[1])).toEqual([
      { includeCost: true },
      { includeCost: false },
    ]);
    expect(await built.withIdempotency.mock.results[0].value).toEqual({ eventId: EVENT });
  });

  it('바뀐 것이 없으면 아무것도 쓰지 않는다', async () => {
    const built = build(receiptEvent());

    await built.edit({ quantity: 20, warehouseId: 'old', supplierId: 'supplier', unitCost: 1200, memo: '' });

    expect(built.calls).toEqual([]);
    expect(built.writes).toEqual([]);
  });
});

describe('권한', () => {
  const OPERATE = { operate: true, adjust: false, cost: false };

  it('operate 만 있으면 메모는 되고 원가는 403 이다', async () => {
    const built = build(receiptEvent());

    await built.edit({ memo: '상자 눌림' }, OPERATE);
    expect(built.writes).toEqual([{ kind: 'line', values: { memo: '상자 눌림' } }]);

    const refused = build(receiptEvent());
    await expectRefused(refused, refused.edit({ unitCost: 900 }, OPERATE), ForbiddenError, '원가를 고칠 권한이 없어요');
  });

  it('원가를 못 보는 사람은 지금 원가와 같은 값을 보내도 403 이다', async () => {
    const built = build(receiptEvent());

    await expectRefused(
      built,
      built.edit({ unitCost: 1200 }, { ...ALL, cost: false }),
      ForbiddenError,
      '원가를 고칠 권한이 없어요',
    );
  });

  it('권한 없는 항목이 섞이면 권한 있는 수량도 바꾸지 않는다', async () => {
    const built = build(receiptEvent());

    await expectRefused(
      built,
      built.edit({ quantity: 13, supplierId: 'other' }, OPERATE),
      ForbiddenError,
      '공급처를 고칠 권한이 없어요',
    );
  });
});

describe('공급처, 원가, 메모', () => {
  it('저장된 줄이 없는 옛 기록도 공급처와 원가를 적는다', async () => {
    const built = build(receiptEvent());

    await built.edit({ supplierId: 'other', unitCost: 0 });

    expect(built.writes).toEqual([
      {
        kind: 'details',
        values: { eventId: EVENT, supplierId: 'other', unitCost: 0 },
        set: { supplierId: 'other', unitCost: 0, updatedAt: expect.any(Date) as unknown },
      },
    ]);
  });

  it('입고가 아닌 기록의 메모와 처리중은 기록에 적는다', async () => {
    const built = build(readonlyEvent());

    await built.edit({ memo: '확인', noteStatus: 'in_progress' });

    expect(built.writes).toMatchObject([
      { kind: 'details', values: { eventId: EVENT, memo: '확인', inProgress: true } },
    ]);
    expect(built.calls).toEqual([]);
  });

  it('출고와 이동은 메모 말고는 거절한다', async () => {
    for (const change of [{ quantity: 3 }, { warehouseId: 'new' }, { supplierId: 'other' }, { unitCost: 1 }]) {
      const built = build(readonlyEvent());

      await expectRefused(built, built.edit({ ...change, memo: '확인' }), ConflictError, '이 기록은 수정할 수 없어요');
    }
  });

  it('처리완료는 지금 메모를 완료한 메모로 옮기고 비운다', async () => {
    const built = build(receiptEvent({ memo: '눌림' }));

    await built.edit({ noteStatus: 'done' });

    expect(built.writes).toMatchObject([
      { kind: 'note', values: { eventId: EVENT, memo: '눌림', actorId: ACTOR } },
      { kind: 'line', values: { memo: null } },
      { kind: 'details', values: { inProgress: false } },
    ]);
  });

  it('처리완료하는 사이 물류앱이 메모를 바꾸면 바뀐 메모를 옮긴다', async () => {
    const built = build(receiptEvent({ memo: '눌림' }), { lineMemo: ' 찢어짐 ' });

    await built.edit({ noteStatus: 'done' });

    expect(built.lineLock).toHaveBeenCalledWith('update');
    expect(built.writes[0]).toMatchObject({ kind: 'note', values: { memo: '찢어짐' } });
  });

  it('처리완료하는 사이 메모가 지워지면 400 이다', async () => {
    const built = build(receiptEvent({ memo: '눌림' }), { lineMemo: null });

    await expectRefused(built, built.edit({ noteStatus: 'done' }), BadRequestError, '작업메모를 적어 주세요');
  });

  it('같이 보낸 새 메모로 처리완료한다', async () => {
    const built = build(adjustmentEvent('adjust_up', 3, { memo: '옛 메모' }));

    await built.edit({ memo: ' 새 메모 ', noteStatus: 'done' });

    expect(built.writes).toMatchObject([
      { kind: 'note', values: { memo: '새 메모' } },
      { kind: 'details', values: { memo: null, inProgress: false } },
    ]);
  });

  it('메모 없이 처리완료하면 400 이다', async () => {
    const built = build(receiptEvent({ memo: '  ' }));

    await expectRefused(built, built.edit({ noteStatus: 'done' }), BadRequestError, '작업메모를 적어 주세요');
  });
});
