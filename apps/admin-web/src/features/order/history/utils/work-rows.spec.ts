import type {
  OrderWork,
  WorkBox,
} from '@/lib/api/domains/orders/order-work-view.client';
import type { OrderLineRow } from '../hooks/use-order-rows';
import {
  buildWorkRows,
  bulkItemsOf,
  progressOf,
  rowStateOf,
  splitBlockOf,
  delayDaysOf,
  isHeldRow,
  isShipHeldRow,
} from './work-rows';

const line = (
  lineId: string,
  over: Partial<OrderLineRow> = {}
): OrderLineRow => ({
  rowId: `o1-${lineId}`,
  rowSeq: 0,
  orderId: 'o1',
  lineId,
  lineIndex: 1,
  orderLineCount: 2,
  isFirstOfOrder: lineId === 'a',
  orderNo: '20261201-1',
  channelOrderId: 'order_1',
  orderDate: '2026-12-01',
  channel: 'medusa',
  cancelRequest: null,
  orderStatus: 'confirmed',
  memoLoaded: true,
  variantId: 'v',
  productName: `상품 ${lineId}`,
  quantity: 4,
  unitPrice: 100,
  totalPrice: 400,
  warehouseCancelPendingQty: 0,
  isMatched: true,
  isDirect: false,
  shipmentPhase: 'preparing',
  digitalPhase: null,
  lines: ['a', 'b'].map((id) => ({
    id,
    variantId: 'v',
    productName: `상품 ${id}`,
    quantity: 4,
  })),
  ...over,
});

const box = (
  shipmentId: string,
  lines: [lineId: string, qty: number, reserved?: number][],
  over: Partial<WorkBox> = {}
): WorkBox => ({
  shipmentId,
  status: 'draft',
  supplierBox: false,
  supplierName: null,
  shipHoldUntil: null,
  manifestVersion: 1,
  otherOrders: false,
  orderIds: [],
  totalQty: lines.reduce((sum, [, qty]) => sum + qty, 0),
  inBatch: false,
  waybill: null,
  dispatchAttemptId: null,
  lines: lines.map(([lineId, qty, reserved = qty]) => ({
    shipmentLineId: `${shipmentId}-${lineId}`,
    lineVersion: 1,
    salesOrderLineId: lineId,
    skuId: `sku-${lineId}`,
    qty,
    reservedQty: reserved,
    allocationTier: 'normal',
  })),
  ...over,
});

const work = (boxes: WorkBox[], perUnit = 1): Map<string, OrderWork> =>
  new Map([
    [
      'o1',
      {
        salesOrderId: 'o1',
        fulfillmentOrderId: 'fo1',
        warehouseId: 'w',
        warehouseName: '창고',
        boxes,
        csRecords: [],
        lines: ['a', 'b'].map((id) => ({
          salesOrderLineId: id,
          canceledQty: 0,
          matchingId: null,
          matchingStatus: null,
          matchingStrategy: null,
          matchedSkus: [],
          compositionSource: null,
          composition: [],
          allocationTier: 'normal',
          items: [
            {
              skuId: `sku-${id}`,
              skuCode: id,
              skuName: id,
              qtyPerUnit: perUnit,
              stockQty: 1,
            },
          ],
        })),
      },
    ],
  ]);

const rows = [line('a'), line('b')];

describe('buildWorkRows', () => {
  it('나뉜 라인은 상자마다 한 줄이 되고 수량·금액이 나뉜다', () => {
    const out = buildWorkRows(
      rows,
      work([
        box('s1', [
          ['a', 3],
          ['b', 4],
        ]),
        box('s2', [['a', 1]]),
      ])
    );

    expect(
      out.map((r) => [r.lineId, r.box?.shipmentId, r.boxQuantity, r.boxAmount])
    ).toEqual([
      ['a', 's1', 3, 300],
      ['b', 's1', 4, 400],
      ['a', 's2', 1, 100],
    ]);
    expect(out.map((r) => r.isFirstOfBox)).toEqual([true, false, true]);
    expect(out.map((r) => r.boxRowCount)).toEqual([2, 2, 1]);
    // 묶음이 둘 이상이면 주문 안에서 몇 번째 묶음인지 매긴다
    expect(out.map((r) => r.boxSeq)).toEqual([1, 1, 2]);
    expect(out.filter((r) => r.isFirstOfOrder)).toHaveLength(1);
    expect(new Set(out.map((r) => r.workKey)).size).toBe(3);
  });

  it('한 묶음뿐인 주문과 상자 밖 줄이 따로 묶인 주문', () => {
    expect(
      buildWorkRows(
        rows,
        work([
          box('s1', [
            ['a', 3],
            ['b', 4],
          ]),
        ])
      ).map((r) => r.boxSeq)
    ).toEqual([null, null]);
    expect(
      buildWorkRows(rows, work([box('s1', [['a', 3]])])).map((r) => [
        r.lineId,
        r.boxSeq,
      ])
    ).toEqual([
      ['a', 1],
      ['b', 2],
    ]);
  });

  it('세트가 쪼개지면 수량을 지어내지 않는다', () => {
    const out = buildWorkRows(
      [rows[0]],
      work([box('s1', [['a', 3]]), box('s2', [['a', 5]])], 2)
    );

    expect(out.map((r) => r.boxQuantity)).toEqual([null, null]);
  });

  it('조회 결과가 없어도 주문 줄은 그대로 나온다', () => {
    const out = buildWorkRows(rows, new Map());

    expect(out).toHaveLength(2);
    expect(out[0].boxQuantity).toBe(4);
  });
});

describe('rowStateOf · progressOf', () => {
  const state = (b: WorkBox) =>
    rowStateOf(buildWorkRows([rows[0]], work([b]))[0])?.label;

  it('발송보류 중인 상자는 발송보류로 보이고, 할당제외와 따로 판정한다', () => {
    const held = box('s1', [['a', 4]], {
      shipHoldUntil: '9999-12-30T15:00:00.000Z',
    });
    const [row] = buildWorkRows([rows[0]], work([held]));

    expect(state(held)).toBe('발송보류');
    expect(isShipHeldRow(row)).toBe(true);
    expect(isHeldRow(row)).toBe(false);
    expect(
      isShipHeldRow(buildWorkRows([rows[0]], work([box('s1', [['a', 4]])]))[0])
    ).toBe(false);
  });

  it('수량을 모두 취소한 줄은 취소로 보인다', () => {
    const [order] = work([]).values();
    const lines = order.lines.map((l) => ({ ...l, canceledQty: 4 }));
    const [row] = buildWorkRows(
      [rows[0]],
      new Map([['o1', { ...order, lines }]])
    );

    expect(rowStateOf(row)?.label).toBe('취소');
    expect(
      rowStateOf({ ...row, shipmentPhase: 'external_shipped' })?.label
    ).toBe('취소');
  });

  it('발송 전 줄만 한국 날짜로 며칠 지연인지 센다', () => {
    const [row] = buildWorkRows(
      [{ ...rows[0], orderDate: '2026-11-29T16:00:00Z' }],
      work([box('s', [['a', 4]])])
    );
    const now = new Date('2026-12-01T01:00:00Z');

    expect(delayDaysOf(row, now)).toBe(1);
    expect(delayDaysOf(row, new Date('2026-11-30T14:00:00Z'))).toBe(0);
    expect(
      delayDaysOf({ ...row, box: { ...row.box!, status: 'shipped' } }, now)
    ).toBe(0);
  });

  it('예약 수량으로 출고 가능 여부를 가른다', () => {
    expect(state(box('s', [['a', 4, 4]]))).toBe('출고가능');
    expect(state(box('s', [['a', 4, 1]]))).toBe('부분출고');
    expect(state(box('s', [['a', 4, 0]]))).toBe('출고불가');
    expect(state(box('s', [['a', 4]], { status: 'in_transit' }))).toBe(
      '배송중'
    );
  });

  it('상자별로 발송 여부를 본다', () => {
    const out = buildWorkRows(
      rows,
      work([
        box('s1', [['a', 4]], { status: 'shipped' }),
        box('s2', [['b', 4]]),
      ])
    );

    expect(out.map((r) => progressOf(r)[2].done)).toEqual([true, false]);
  });
});

describe('외부 출고 주문', () => {
  it('열린 상자가 남아 있어도 발송된 것으로 보고 명령을 막는다', () => {
    const [row] = buildWorkRows(
      [line('a', { shipmentPhase: 'external_shipped' })],
      work([box('s', [['a', 4]])])
    );

    expect(rowStateOf(row)?.label).toBe('외부 출고');
    expect(progressOf(row)[2].done).toBe(true);
    expect(splitBlockOf(row)).not.toBeNull();
    expect(bulkItemsOf('cancel', [row])[0].target).toBeNull();
    expect(bulkItemsOf('hold', [row])[0].target).toBeNull();
  });
});

describe('디지털 줄', () => {
  it('다운로드 단계를 배지로 보이고, 디지털 주문은 발송된 것으로 막지 않는다', () => {
    const digital = (over: Partial<OrderLineRow>) =>
      buildWorkRows([line('a', over)], work([]))[0];

    expect(rowStateOf(digital({ digitalPhase: 'download_ready' }))?.label).toBe(
      '다운로드 가능'
    );
    expect(
      rowStateOf(
        digital({
          digitalPhase: 'downloaded',
          shipmentPhase: 'external_shipped',
        })
      )?.label
    ).toBe('다운로드 완료');
    expect(
      rowStateOf(digital({ digitalPhase: 'download_waiting' }))?.label
    ).toBe('다운로드 대기');
    expect(
      bulkItemsOf('cancel', [
        digital({
          digitalPhase: 'downloaded',
          shipmentPhase: 'downloaded',
        }),
      ])[0].target
    ).not.toBeNull();
  });
});

describe('splitBlockOf', () => {
  it('송장이 있거나 수량이 하나면 막는다', () => {
    const block = (b: WorkBox) =>
      splitBlockOf(buildWorkRows([rows[0]], work([b]))[0]);
    const waybill = {
      id: 'w',
      trackingNo: '1',
      carrier: 'HANJIN',
      status: 'issued',
    };

    expect(block(box('s', [['a', 4]]))).toBeNull();
    expect(block(box('s', [['a', 4]], { waybill }))).toContain('송장');
    expect(block(box('s', [['a', 1]]))).toBe('나눌 수량 없음');
    expect(block(box('s', [['a', 4]], { status: 'planned' }))).toBe(
      '출고 확정된 상자'
    );
  });
});

describe('bulkItemsOf', () => {
  it('전부 고르면 전체 취소, 일부면 고른 줄만 취소', () => {
    const all = buildWorkRows(
      rows,
      work([
        box('s1', [
          ['a', 4],
          ['b', 4],
        ]),
      ])
    );

    expect(bulkItemsOf('cancel', all)[0].target).toEqual({
      kind: 'cancel',
      salesOrderId: 'o1',
      lines: undefined,
    });
    expect(bulkItemsOf('cancel', [all[1]])[0].target).toEqual({
      kind: 'cancel',
      salesOrderId: 'o1',
      lines: [{ salesOrderLineId: 'b', quantity: 4 }],
    });
  });

  it('나뉜 라인은 한쪽만 고르면 취소하지 않고, 모두 고르면 합쳐서 취소한다', () => {
    const out = buildWorkRows(
      rows,
      work([
        box('s1', [
          ['a', 3],
          ['b', 4],
        ]),
        box('s2', [['a', 1]]),
      ])
    );
    const a = out.filter((r) => r.lineId === 'a');

    expect(bulkItemsOf('cancel', [a[1]])[0].target).toBeNull();
    expect(bulkItemsOf('cancel', a)[0].target).toMatchObject({
      lines: [{ salesOrderLineId: 'a', quantity: 4 }],
    });
  });

  it('일부 취소된 라인은 상자에 남은 수량만 취소한다', () => {
    const out = buildWorkRows(
      rows,
      work([
        box('s1', [
          ['a', 2],
          ['b', 4],
        ]),
      ])
    );

    expect(out[0].boxQuantity).toBe(2);
    expect(out[0].boxAmount).toBe(200);
    expect(bulkItemsOf('cancel', [out[0]])[0].target).toMatchObject({
      lines: [{ salesOrderLineId: 'a', quantity: 2 }],
    });
  });

  it('세트 구성품이 상자별로 갈리면 판매 수량으로 세지 않는다', () => {
    const works = work([box('s1', [['a', 4]]), box('s2', [['a', 4]])]);
    const order = works.get('o1');

    if (!order) {
      throw new Error('fixture');
    }

    order.lines[0].items.push({
      skuId: 'sku-a2',
      skuCode: 'a2',
      skuName: 'a2',
      qtyPerUnit: 1,
      stockQty: 1,
    });
    order.boxes[1].lines[0].skuId = 'sku-a2';
    const out = buildWorkRows([rows[0]], works);

    expect(out.map((r) => r.boxQuantity)).toEqual([null, null]);
    expect(bulkItemsOf('cancel', [out[0]])[0].target).toBeNull();
  });

  it('발송한 줄과 외부 판매처 주문은 취소에서 뺀다', () => {
    const shipped = buildWorkRows(
      rows,
      work([
        box(
          's1',
          [
            ['a', 4],
            ['b', 4],
          ],
          { status: 'shipped' }
        ),
      ])
    );
    const naver = buildWorkRows([line('a', { channel: 'naver' })], new Map());

    expect(bulkItemsOf('cancel', shipped)[0].target).toBeNull();
    expect(bulkItemsOf('cancel', naver)[0].target).toBeNull();
  });

  it('같은 상자의 줄을 여럿 골라도 송장은 한 번만 지운다', () => {
    const waybill = {
      id: 'w',
      trackingNo: '1',
      carrier: 'HANJIN',
      status: 'issued',
    };
    const out = buildWorkRows(
      rows,
      work([
        box(
          's1',
          [
            ['a', 4],
            ['b', 4],
          ],
          { waybill }
        ),
      ])
    );

    expect(bulkItemsOf('waybill', out)).toHaveLength(1);
  });

  it('할당제외가 아닌 주문은 할당제외해제 대상이 아니다', () => {
    const out = buildWorkRows(rows, work([box('s1', [['a', 4]])]));

    expect(bulkItemsOf('unhold', out)[0].blocked).toBe('할당제외 아님');
    expect(bulkItemsOf('hold', out)[0].target).toEqual({
      kind: 'tier',
      fulfillmentOrderId: 'fo1',
      tier: 'hold',
    });
  });
});
