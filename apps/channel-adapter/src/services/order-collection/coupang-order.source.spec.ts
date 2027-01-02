import { Logger } from '@nestjs/common';
import type { GetReturnRequestsParams } from '../../zods/coupang';
import { CoupangCancelReceiptReader, CoupangOrderSheetReader, CoupangOrderSource } from './coupang-order.source';

// 🔒 전부 가짜 값이다 — 실제 쿠팡 응답(수취인·주소·연락처·주문번호)을 커밋하지 않는다.
const NOW = new Date('2026-11-11T03:00:00.000Z'); // KST 2026-11-11 12:00
const ORDER_A = '200000000000000001';
const ORDER_B = '200000000000000002';
const BOX_A1 = '100000000000000001';
const BOX_A2 = '100000000000000002';
const BOX_B1 = '100000000000000003';

const money = (units: number) => ({ currencyCode: 'KRW', units, nanos: 0 });

const item = (vendorItemId: number, overrides: Record<string, unknown> = {}) => ({
  vendorItemId,
  vendorItemName: `테스트 상품 ${vendorItemId}`,
  shippingCount: 2,
  cancelCount: 0,
  holdCountForCancel: 0,
  salesPrice: money(10000),
  orderPrice: money(20000),
  ...overrides,
});

const sheet = (
  orderId: string,
  shipmentBoxId: string,
  status: string,
  orderItems: unknown[],
  overrides: Record<string, unknown> = {},
) => ({
  shipmentBoxId,
  orderId,
  status,
  orderedAt: '2026-11-11T09:00:00',
  paidAt: '2026-11-11T09:05:00',
  shippingPrice: money(3000),
  receiver: {
    name: '테스트수취인',
    safeNumber: '050-0000-0000',
    receiverNumber: null,
    addr1: '서울시 테스트구 1',
    addr2: '2층',
    postCode: '00000',
  },
  orderItems,
  ...overrides,
});

const receipt = (
  receiptId: string,
  orderId: string,
  receiptStatus: string,
  returnItems: Array<{ vendorItemId: number; cancelCount: number }>,
) => ({
  receiptId,
  orderId,
  receiptType: 'CANCEL',
  receiptStatus,
  createdAt: '2026-11-11T10:00:00',
  cancelCountSum: returnItems.reduce((sum, entry) => sum + entry.cancelCount, 0),
  returnItems: returnItems.map((entry) => ({ ...entry, vendorItemName: '테스트 상품', purchaseCount: 2 })),
});

describe('CoupangOrderSource', () => {
  let sheetsByStatus: Record<string, Array<ReturnType<typeof sheet>>>;
  let singleSheets: Record<string, unknown[]>;
  let stopRequests: unknown[];
  let instantCancels: unknown[];
  let getAllOrderSheetsByStatus: jest.Mock<Promise<readonly unknown[]>, [string, string, string]>;
  let getSingleOrderSheetByOrderId: jest.Mock<Promise<{ data?: readonly unknown[] | null }>, [string]>;
  let acknowledgeOrdersheets: jest.Mock<
    ReturnType<CoupangOrderSheetReader['acknowledgeOrdersheets']>,
    Parameters<CoupangOrderSheetReader['acknowledgeOrdersheets']>
  >;
  let getReturnRequests: jest.Mock<
    Promise<{ code?: number; message?: string; data?: unknown; nextToken?: string }>,
    [GetReturnRequestsParams]
  >;
  let collected: Set<string>;
  let cancelSent: Set<string>;
  let source: CoupangOrderSource;

  beforeEach(() => {
    collected = new Set();
    cancelSent = new Set();
    jest.useFakeTimers({ now: NOW, doNotFake: ['nextTick', 'queueMicrotask', 'setImmediate'] });
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);

    sheetsByStatus = { ACCEPT: [], INSTRUCT: [] };
    singleSheets = {};
    stopRequests = [];
    instantCancels = [];
    getAllOrderSheetsByStatus = jest.fn((_from: string, _to: string, status: string) =>
      Promise.resolve(sheetsByStatus[status] ?? []),
    );
    // 단건 조회는 따로 정하지 않으면 스캔에 보인 그 주문의 상자를 그대로 돌려준다(상자가 전부 스캔에 보이는 평범한 경우).
    getSingleOrderSheetByOrderId = jest.fn((orderId: string) =>
      Promise.resolve({
        data:
          singleSheets[orderId] ??
          Object.values(sheetsByStatus)
            .flat()
            .filter((row) => row.orderId === orderId),
      }),
    );
    getReturnRequests = jest.fn((params: GetReturnRequestsParams) =>
      Promise.resolve({ data: params.cancelType === 'CANCEL' ? instantCancels : stopRequests }),
    );
    acknowledgeOrdersheets = jest.fn(({ shipmentBoxIds }) =>
      Promise.resolve({
        responseCode: 0,
        responseList: shipmentBoxIds.map((shipmentBoxId) => ({
          shipmentBoxId,
          succeed: true,
          resultCode: 'SUCCESS',
          retryRequired: false,
          resultMessage: '',
        })),
      }),
    );
    const orderClient: CoupangOrderSheetReader = {
      getAllOrderSheetsByStatus,
      getSingleOrderSheetByOrderId,
      acknowledgeOrdersheets,
    };
    const returnClient: CoupangCancelReceiptReader = { getReturnRequests };
    const pick = (from: Set<string>) => (_channel: string, ids: readonly string[]) =>
      Promise.resolve(new Set(ids.filter((id) => from.has(id))));
    source = new CoupangOrderSource(orderClient, returnClient, {
      collectedOrderIds: pick(collected),
      cancelledOrderIds: pick(cancelSent),
    });
  });

  afterEach(() => {
    delete process.env.COUPANG_VENDOR_ID;
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it('결제완료 주문은 accepted, 줄 키는 orderId:vendorItemId', async () => {
    sheetsByStatus.ACCEPT = [
      sheet(ORDER_A, BOX_A1, 'ACCEPT', [
        item(300000001),
        item(300000002, { shippingCount: 1, orderPrice: money(10000) }),
      ]),
    ];

    const { snapshots, fetchFailures } = await source.fetchOrdersInWindow(new Date('2026-11-11T02:00:00.000Z'));

    expect(fetchFailures).toEqual([]);
    expect(snapshots).toHaveLength(1);
    const [snapshot] = snapshots;
    expect(snapshot.externalOrderId).toBe(ORDER_A);
    expect(snapshot.paymentState).toBe('accepted');
    expect(snapshot.customerId).toBeNull();
    expect(snapshot.lines).toEqual([
      {
        channelOrderItemId: `${ORDER_A}:300000001`,
        channelProductId: '300000001',
        productName: '테스트 상품 300000001',
        quantity: 2,
        unitPrice: 10000,
      },
      {
        channelOrderItemId: `${ORDER_A}:300000002`,
        channelProductId: '300000002',
        productName: '테스트 상품 300000002',
        quantity: 1,
        unitPrice: 10000,
      },
    ]);
    expect(snapshot.amounts).toEqual({
      total: 33000,
      subtotal: 30000,
      shipping: 3000,
      discount: 0,
      currency: 'KRW',
      allLinesTotal: 33000,
    });
    expect(snapshot.shippingAddress).toEqual({
      recipientName: '테스트수취인',
      phone: '050-0000-0000',
      postalCode: '00000',
      roadAddress: '서울시 테스트구 1',
      detailAddress: '2층',
    });
    // 첫 상자 결제 시각(offset 없음 → KST) 을 UTC ISO 로.
    expect(snapshot.createdAt).toBe('2026-11-11T00:05:00.000Z');
    expect(snapshot.sourceUpdatedAt).toBe(NOW.toISOString());
    expect(snapshot.lifecycle).toEqual([]);
    expect(snapshot.orderCancelled).toBeUndefined();
    expect(snapshot.raw).toEqual({ externalOrderId: ORDER_A, orderSheets: sheetsByStatus.ACCEPT, cancelReceipts: [] });

    // 결제완료·상품준비중은 지금−31일 ~ 지금, 일 단위(KST).
    expect(getAllOrderSheetsByStatus).toHaveBeenCalledWith('2026-10-11+09:00', '2026-11-11+09:00', 'ACCEPT');
    expect(getAllOrderSheetsByStatus).toHaveBeenCalledWith('2026-10-11+09:00', '2026-11-11+09:00', 'INSTRUCT');
    expect(getReturnRequests).toHaveBeenCalledWith(
      expect.objectContaining({
        status: 'RU',
        cancelType: 'RETURN',
        createdAtFrom: '2026-10-11',
        createdAtTo: '2026-11-11',
      }),
    );
  });

  it('상품준비중뿐인 주문은 pending — 셀메이트 몫이면 만들지 않는다', async () => {
    sheetsByStatus.INSTRUCT = [sheet(ORDER_A, BOX_A1, 'INSTRUCT', [item(300000001)])];

    const { snapshots } = await source.fetchOrdersInWindow(null);

    expect(snapshots).toHaveLength(1);
    expect(snapshots[0].paymentState).toBe('pending');
  });

  it('상자 둘 중 하나가 아직 결제완료면 주문은 accepted', async () => {
    sheetsByStatus.ACCEPT = [sheet(ORDER_A, BOX_A1, 'ACCEPT', [item(300000001)])];
    sheetsByStatus.INSTRUCT = [
      sheet(ORDER_A, BOX_A2, 'INSTRUCT', [item(300000002)], { shippingPrice: money(2500) }),
      sheet(ORDER_B, BOX_B1, 'INSTRUCT', [item(300000003)]),
    ];

    const { snapshots } = await source.fetchOrdersInWindow(null);

    const orderA = snapshots.find((snapshot) => snapshot.externalOrderId === ORDER_A);
    expect(orderA?.paymentState).toBe('accepted');
    expect(orderA?.lines.map((line) => line.channelOrderItemId)).toEqual([
      `${ORDER_A}:300000001`,
      `${ORDER_A}:300000002`,
    ]);
    expect(orderA?.amounts.shipping).toBe(5500);
    expect(snapshots.find((snapshot) => snapshot.externalOrderId === ORDER_B)?.paymentState).toBe('pending');
  });

  it('같은 상자가 두 스캔에 다 잡혀도(스캔 사이 상태 전이) 한 번만 센다', async () => {
    sheetsByStatus.ACCEPT = [sheet(ORDER_A, BOX_A1, 'ACCEPT', [item(300000001)])];
    sheetsByStatus.INSTRUCT = [sheet(ORDER_A, BOX_A1, 'INSTRUCT', [item(300000001)])];

    const { snapshots, fetchFailures } = await source.fetchOrdersInWindow(null);

    expect(fetchFailures).toEqual([]);
    expect(snapshots).toHaveLength(1);
    expect(snapshots[0].lines).toHaveLength(1);
  });

  it('부분 취소 확정은 줄 단위 OrderCancelled, 수량은 cancelCount', async () => {
    sheetsByStatus.INSTRUCT = [
      sheet(ORDER_A, BOX_A1, 'INSTRUCT', [
        item(300000001, { shippingCount: 3, cancelCount: 1, orderPrice: money(30000) }),
        item(300000002, { shippingCount: 1, cancelCount: 1, orderPrice: money(10000) }),
        item(300000003, { shippingCount: 1, orderPrice: money(10000) }),
      ]),
    ];

    const { snapshots } = await source.fetchOrdersInWindow(null);

    const [snapshot] = snapshots;
    expect(snapshot.paymentState).toBe('pending');
    // 줄 수량은 원 수량, 전량 취소된 줄만 cancelled.
    expect(snapshot.lines.map((line) => [line.channelOrderItemId, line.quantity, line.cancelled ?? false])).toEqual([
      [`${ORDER_A}:300000001`, 3, false],
      [`${ORDER_A}:300000002`, 1, true],
      [`${ORDER_A}:300000003`, 1, false],
    ]);
    // 살아 있는 수량(2 + 0 + 1) × 10000 + 배송비 3000 / 전 품목 orderPrice 합 + 배송비.
    expect(snapshot.amounts.total).toBe(33000);
    expect(snapshot.amounts.allLinesTotal).toBe(53000);
    expect(snapshot.orderCancelled).toBeUndefined();
    expect(snapshot.lifecycle).toEqual([
      {
        eventType: 'OrderCancelled',
        eventKey: `cancelled:${ORDER_A}:300000001:1`,
        payload: {
          reason: 'CUSTOMER_REQUEST',
          reasonDetail: expect.any(String),
          cancelledBy: 'coupang',
          cancelledAt: NOW.toISOString(),
          refundRequired: false,
          cancelledLines: [{ channelOrderItemId: `${ORDER_A}:300000001`, quantity: 1 }],
        },
        rawEvent: expect.objectContaining({ vendorItemId: '300000001', cancelCount: 1 }),
      },
      {
        eventType: 'OrderCancelled',
        eventKey: `cancelled:${ORDER_A}:300000002:1`,
        payload: expect.objectContaining({
          cancelledLines: [{ channelOrderItemId: `${ORDER_A}:300000002`, quantity: 1 }],
        }),
        rawEvent: expect.objectContaining({ vendorItemId: '300000002' }),
      },
    ]);
  });

  it('전 품목 전량 취소면 주문 단위 OrderCancelled 한 건과 terminal', async () => {
    collected.add(ORDER_A);
    singleSheets[ORDER_A] = [sheet(ORDER_A, BOX_A1, 'ACCEPT', [item(300000001, { cancelCount: 2 })])];
    instantCancels = [
      receipt('500000000000000001', ORDER_A, 'CANCEL_REQUEST', [{ vendorItemId: 300000001, cancelCount: 2 }]),
    ];

    const { snapshots } = await source.fetchOrdersInWindow(null);

    const [snapshot] = snapshots;
    // 상자가 결제완료로 남아 있어도 전량 취소된 주문은 만들 판매주문이 없다.
    expect(snapshot.paymentState).toBe('terminal');
    expect(snapshot.orderCancelled).toBe(true);
    expect(snapshot.amounts.total).toBe(3000);
    expect(snapshot.lifecycle).toEqual([
      {
        eventType: 'OrderCancelled',
        eventKey: 'cancelled',
        payload: {
          reason: 'CUSTOMER_REQUEST',
          reasonDetail: expect.any(String),
          cancelledBy: 'coupang',
          cancelledAt: NOW.toISOString(),
          refundRequired: false,
        },
        rawEvent: expect.any(Object),
      },
    ]);
  });

  it('holdCountForCancel 만 있으면 취소 관측을 내지 않는다', async () => {
    sheetsByStatus.INSTRUCT = [sheet(ORDER_A, BOX_A1, 'INSTRUCT', [item(300000001, { holdCountForCancel: 1 })])];

    const { snapshots } = await source.fetchOrdersInWindow(null);

    expect(snapshots[0].lifecycle).toEqual([]);
    expect(snapshots[0].lines[0].cancelled).toBeUndefined();
  });

  it('출고중지요청은 receiptId 를 참조·키로 한 ChannelCancelRequested', async () => {
    sheetsByStatus.INSTRUCT = [sheet(ORDER_A, BOX_A1, 'INSTRUCT', [item(300000001), item(300000002)])];
    stopRequests = [
      receipt('500000000000000001', ORDER_A, 'RELEASE_STOP_UNCHECKED', [
        { vendorItemId: 300000001, cancelCount: 2 },
        { vendorItemId: 300000002, cancelCount: 0 },
      ]),
      receipt('500000000000000002', ORDER_A, 'RETURNS_UNCHECKED', [{ vendorItemId: 300000002, cancelCount: 1 }]),
    ];

    const { snapshots } = await source.fetchOrdersInWindow(null);

    // 상품준비중 주문이라 상자 전체를 단건 조회로 한 번 싣는다 — 출고중지요청 때문에 또 부르지는 않는다.
    expect(getSingleOrderSheetByOrderId).toHaveBeenCalledTimes(1);
    expect(getSingleOrderSheetByOrderId).toHaveBeenCalledWith(ORDER_A);
    const [snapshot] = snapshots;
    expect(snapshot.lifecycle).toEqual([
      {
        eventType: 'ChannelCancelRequested',
        eventKey: 'cancel-request:500000000000000001',
        payload: {
          channelRequestRef: '500000000000000001',
          channelRequestKey: '500000000000000001',
          needsApproval: true,
          requestedAt: '2026-11-11T01:00:00.000Z',
          // 수량 0 인 품목은 싣지 않는다(계약은 양수).
          items: [{ channelOrderItemId: `${ORDER_A}:300000001`, quantity: 2 }],
        },
        rawEvent: expect.objectContaining({ receiptId: '500000000000000001', cancelCountSum: 2 }),
      },
      {
        eventType: 'ChannelCancelRequested',
        eventKey: 'cancel-request:500000000000000002',
        payload: expect.objectContaining({
          channelRequestRef: '500000000000000002',
          needsApproval: false,
          items: [{ channelOrderItemId: `${ORDER_A}:300000002`, quantity: 1 }],
        }),
        rawEvent: expect.any(Object),
      },
    ]);
    expect(snapshot.raw).toEqual({
      externalOrderId: ORDER_A,
      orderSheets: sheetsByStatus.INSTRUCT,
      cancelReceipts: stopRequests,
    });
  });

  it('스캔에 없는 주문의 출고중지요청은 단건 조회로 스냅샷을 만든다', async () => {
    singleSheets[ORDER_B] = [sheet(ORDER_B, BOX_B1, 'DEPARTURE', [item(300000003)])];
    stopRequests = [
      receipt('500000000000000003', ORDER_B, 'RELEASE_STOP_UNCHECKED', [{ vendorItemId: 300000003, cancelCount: 2 }]),
    ];

    const { snapshots, fetchFailures } = await source.fetchOrdersInWindow(null);

    expect(getSingleOrderSheetByOrderId).toHaveBeenCalledWith(ORDER_B);
    expect(fetchFailures).toEqual([]);
    expect(snapshots).toHaveLength(1);
    expect(snapshots[0].externalOrderId).toBe(ORDER_B);
    expect(snapshots[0].paymentState).toBe('pending');
    expect(snapshots[0].lifecycle.map((observation) => observation.eventKey)).toEqual([
      'cancel-request:500000000000000003',
    ]);
  });

  it('단건 조회가 실패하면 그 주문만 fetchFailures 로 간다', async () => {
    sheetsByStatus.ACCEPT = [sheet(ORDER_A, BOX_A1, 'ACCEPT', [item(300000001)])];
    stopRequests = [
      receipt('500000000000000003', ORDER_B, 'RELEASE_STOP_UNCHECKED', [{ vendorItemId: 300000003, cancelCount: 1 }]),
    ];
    getSingleOrderSheetByOrderId.mockRejectedValue(new Error('쿠팡 500'));

    const { snapshots, fetchFailures, completedWindowEnd } = await source.fetchOrdersInWindow(null);

    expect(snapshots.map((snapshot) => snapshot.externalOrderId)).toEqual([ORDER_A]);
    expect(fetchFailures).toEqual([
      { externalOrderId: ORDER_B, changedAt: NOW.toISOString(), error: expect.stringContaining('쿠팡 500') },
    ]);
    expect(completedWindowEnd).toBeNull();
  });

  it('즉시취소 스캔은 since(없으면 지금−24h) 부터 일 단위로 묻고, 스캔에 없는 수집한 주문은 단건 조회한다', async () => {
    collected.add(ORDER_B);
    singleSheets[ORDER_B] = [sheet(ORDER_B, BOX_B1, 'ACCEPT', [item(300000003, { cancelCount: 2 })])];
    instantCancels = [
      receipt('500000000000000004', ORDER_B, 'CANCEL_REQUEST', [{ vendorItemId: 300000003, cancelCount: 2 }]),
    ];

    const { snapshots } = await source.fetchOrdersInWindow(null);

    expect(getReturnRequests).toHaveBeenCalledWith(
      expect.objectContaining({ cancelType: 'CANCEL', createdAtFrom: '2026-11-10', createdAtTo: '2026-11-11' }),
    );
    expect(getReturnRequests.mock.calls.find(([params]) => params.cancelType === 'CANCEL')?.[0].status).toBeUndefined();
    expect(getSingleOrderSheetByOrderId).toHaveBeenCalledWith(ORDER_B);
    // 즉시취소는 승인할 요청이 아니다 — 취소 관측은 발주서의 cancelCount 가 낸다.
    expect(snapshots[0].lifecycle.map((observation) => observation.eventType)).toEqual(['OrderCancelled']);

    getReturnRequests.mockClear();
    // KST 2026-11-08 10:00 — 31일 상한 안이라 since 의 KST 날짜가 그대로 시작일.
    await source.fetchOrdersInWindow(new Date('2026-11-08T01:00:00.000Z'));
    expect(getReturnRequests).toHaveBeenCalledWith(
      expect.objectContaining({ cancelType: 'CANCEL', createdAtFrom: '2026-11-08' }),
    );

    getReturnRequests.mockClear();
    await source.fetchOrdersInWindow(new Date('2026-08-01T00:00:00.000Z'));
    expect(getReturnRequests).toHaveBeenCalledWith(
      expect.objectContaining({ cancelType: 'CANCEL', createdAtFrom: '2026-10-11' }),
    );
  });

  it('취소 접수 목록은 nextToken 을 따라 끝까지 받는다', async () => {
    sheetsByStatus.INSTRUCT = [sheet(ORDER_A, BOX_A1, 'INSTRUCT', [item(300000001), item(300000002)])];
    getReturnRequests.mockImplementation((params: GetReturnRequestsParams) => {
      if (params.cancelType === 'CANCEL') return Promise.resolve({ data: [] });
      if (!params.nextToken) {
        return Promise.resolve({
          data: [
            receipt('500000000000000001', ORDER_A, 'RELEASE_STOP_UNCHECKED', [
              { vendorItemId: 300000001, cancelCount: 1 },
            ]),
          ],
          nextToken: 'page-2',
        });
      }
      return Promise.resolve({
        data: [
          receipt('500000000000000002', ORDER_A, 'RELEASE_STOP_UNCHECKED', [
            { vendorItemId: 300000002, cancelCount: 1 },
          ]),
        ],
        nextToken: '',
      });
    });

    const { snapshots } = await source.fetchOrdersInWindow(null);

    expect(snapshots[0].lifecycle.map((observation) => observation.eventKey)).toEqual([
      'cancel-request:500000000000000001',
      'cancel-request:500000000000000002',
    ]);
  });

  it('같은 vendorItemId 두 줄인 주문은 fetchFailures 로 간다', async () => {
    sheetsByStatus.ACCEPT = [
      sheet(ORDER_A, BOX_A1, 'ACCEPT', [item(300000001)]),
      sheet(ORDER_A, BOX_A2, 'ACCEPT', [item(300000001)]),
      sheet(ORDER_B, BOX_B1, 'ACCEPT', [item(300000003)]),
    ];

    const { snapshots, fetchFailures } = await source.fetchOrdersInWindow(null);

    expect(snapshots.map((snapshot) => snapshot.externalOrderId)).toEqual([ORDER_B]);
    expect(fetchFailures).toEqual([
      { externalOrderId: ORDER_A, changedAt: NOW.toISOString(), error: expect.stringContaining('같은 옵션 두 줄') },
    ]);
  });

  it('해석할 수 없는 발주서는 그 주문만 fetchFailures 로 간다', async () => {
    sheetsByStatus.ACCEPT = [
      sheet(ORDER_A, BOX_A1, 'ACCEPT', [item(300000001, { shippingCount: undefined })]),
      sheet(ORDER_B, BOX_B1, 'ACCEPT', [item(300000003)]),
    ];

    const { snapshots, fetchFailures } = await source.fetchOrdersInWindow(null);

    expect(snapshots.map((snapshot) => snapshot.externalOrderId)).toEqual([ORDER_B]);
    expect(fetchFailures).toEqual([
      { externalOrderId: ORDER_A, changedAt: NOW.toISOString(), error: expect.stringContaining('shippingCount') },
    ]);
  });

  it('스캔 중 하나라도 실패하면 throw 하고 부분 결과를 내지 않는다', async () => {
    sheetsByStatus.ACCEPT = [sheet(ORDER_A, BOX_A1, 'ACCEPT', [item(300000001)])];
    getReturnRequests.mockImplementation((params: GetReturnRequestsParams) =>
      params.cancelType === 'CANCEL' ? Promise.reject(new Error('쿠팡 429')) : Promise.resolve({ data: [] }),
    );

    await expect(source.fetchOrdersInWindow(null)).rejects.toThrow('쿠팡 429');

    getReturnRequests.mockResolvedValue({ data: [] });
    getAllOrderSheetsByStatus.mockImplementation((_from: string, _to: string, status: string) =>
      status === 'INSTRUCT' ? Promise.reject(new Error('쿠팡 500')) : Promise.resolve(sheetsByStatus[status] ?? []),
    );

    await expect(source.fetchOrdersInWindow(null)).rejects.toThrow('쿠팡 500');
  });

  it('completedWindowEnd 는 주기 시작 시각', async () => {
    const empty = await source.fetchOrdersInWindow(new Date('2026-11-11T02:00:00.000Z'));
    expect(empty).toMatchObject({ snapshots: [], fetchFailures: [], completedWindowEnd: NOW });

    sheetsByStatus.ACCEPT = [sheet(ORDER_A, BOX_A1, 'ACCEPT', [item(300000001)])];
    const withOrder = await source.fetchOrdersInWindow(null);
    expect(withOrder.completedWindowEnd).toEqual(NOW);
    expect(withOrder.snapshots[0].sourceUpdatedAt).toBe(NOW.toISOString());
  });

  describe('상품준비중 주문은 단건 조회로 모든 상자를 싣는다', () => {
    it('상품준비중 상자 옆의 출고된 상자 줄도 스냅샷에 남는다', async () => {
      sheetsByStatus.INSTRUCT = [sheet(ORDER_A, BOX_A1, 'INSTRUCT', [item(300000001)])];
      singleSheets[ORDER_A] = [
        sheet(ORDER_A, BOX_A1, 'INSTRUCT', [item(300000001)]),
        sheet(ORDER_A, BOX_A2, 'DEPARTURE', [item(300000002)]),
      ];

      const { snapshots, fetchFailures } = await source.fetchOrdersInWindow(null);

      expect(fetchFailures).toEqual([]);
      expect(getSingleOrderSheetByOrderId).toHaveBeenCalledWith(ORDER_A);
      expect(snapshots[0].lines.map((line) => line.channelOrderItemId)).toEqual([
        `${ORDER_A}:300000001`,
        `${ORDER_A}:300000002`,
      ]);
      expect(snapshots[0].amounts.shipping).toBe(6000);
      expect(snapshots[0].raw).toEqual({
        externalOrderId: ORDER_A,
        orderSheets: singleSheets[ORDER_A],
        cancelReceipts: [],
      });
    });

    it('결제완료로만 보인 주문은 단건 조회 없이 스캔 행으로 만든다', async () => {
      sheetsByStatus.ACCEPT = [sheet(ORDER_A, BOX_A1, 'ACCEPT', [item(300000001)])];

      await source.fetchOrdersInWindow(null);

      expect(getSingleOrderSheetByOrderId).not.toHaveBeenCalled();
    });

    it('단건 조회가 실패하거나 비면 그 주문만 fetchFailures 로 가고 주기는 계속된다', async () => {
      const ORDER_C = '200000000000000003';
      sheetsByStatus.INSTRUCT = [
        sheet(ORDER_A, BOX_A1, 'INSTRUCT', [item(300000001)]),
        sheet(ORDER_B, BOX_B1, 'INSTRUCT', [item(300000003)]),
        sheet(ORDER_C, '100000000000000004', 'INSTRUCT', [item(300000004)]),
      ];
      singleSheets[ORDER_C] = [];
      const fallback = getSingleOrderSheetByOrderId.getMockImplementation();
      getSingleOrderSheetByOrderId.mockImplementation((orderId: string) =>
        orderId === ORDER_A || !fallback ? Promise.reject(new Error('쿠팡 503')) : fallback(orderId),
      );

      const { snapshots, fetchFailures, completedWindowEnd } = await source.fetchOrdersInWindow(null);

      expect(snapshots.map((snapshot) => snapshot.externalOrderId)).toEqual([ORDER_B]);
      expect(fetchFailures).toEqual([
        { externalOrderId: ORDER_A, changedAt: NOW.toISOString(), error: expect.stringContaining('쿠팡 503') },
        { externalOrderId: ORDER_C, changedAt: NOW.toISOString(), error: expect.stringContaining('비었다') },
      ]);
      expect(completedWindowEnd).toBeNull();
    });

    it('같은 주문은 주기 스캔으로 보든 fetchOrder 로 보든 같은 스냅샷이다', async () => {
      sheetsByStatus.INSTRUCT = [sheet(ORDER_A, BOX_A1, 'INSTRUCT', [item(300000001, { cancelCount: 1 })])];
      singleSheets[ORDER_A] = [
        sheet(ORDER_A, BOX_A1, 'INSTRUCT', [item(300000001, { cancelCount: 1 })]),
        sheet(ORDER_A, BOX_A2, 'DEPARTURE', [item(300000002)]),
      ];

      const { snapshots } = await source.fetchOrdersInWindow(null);
      const replayed = await source.fetchOrder(ORDER_A);

      expect(replayed?.lines).toEqual(snapshots[0].lines);
      expect(replayed?.amounts).toEqual(snapshots[0].amounts);
      expect(replayed?.paymentState).toBe(snapshots[0].paymentState);
      expect(replayed?.shippingAddress).toEqual(snapshots[0].shippingAddress);
      expect(replayed?.raw.orderSheets).toEqual(snapshots[0].raw.orderSheets);
    });
  });

  describe('마켓 재고에서 빠졌는데 core 가 모를 수 있는 수량 (#1246)', () => {
    it('결제완료 주문은 취소를 뺀 수량을 센다', async () => {
      sheetsByStatus.ACCEPT = [
        sheet(ORDER_A, BOX_A1, 'ACCEPT', [item(300000001, { shippingCount: 3, cancelCount: 1 }), item(300000002)]),
      ];

      const { snapshots, caughtUp } = await source.fetchOrdersInWindow(null);

      expect(snapshots[0].marketStock).toEqual([
        { channelItemId: '300000001', unsettledQuantity: 2 },
        { channelItemId: '300000002', unsettledQuantity: 2 },
      ]);
      expect(caughtUp).toBe(true);
    });

    it('상자 하나라도 결제완료면 다른 상자의 줄도 센다', async () => {
      sheetsByStatus.ACCEPT = [sheet(ORDER_A, BOX_A1, 'ACCEPT', [item(300000001)])];
      sheetsByStatus.INSTRUCT = [sheet(ORDER_A, BOX_A2, 'INSTRUCT', [item(300000002)])];

      const { snapshots } = await source.fetchOrdersInWindow(null);

      expect(snapshots[0].marketStock).toEqual([
        { channelItemId: '300000001', unsettledQuantity: 2 },
        { channelItemId: '300000002', unsettledQuantity: 2 },
      ]);
    });

    it('상품준비중뿐이면 우리가 수집한 주문일 때만 세라고 표시한다 — 셀메이트가 가져간 주문일 수 있다', async () => {
      sheetsByStatus.INSTRUCT = [sheet(ORDER_A, BOX_A1, 'INSTRUCT', [item(300000001)])];

      const { snapshots } = await source.fetchOrdersInWindow(null);

      expect(snapshots[0].marketStock).toEqual([
        { channelItemId: '300000001', unsettledQuantity: 2, onlyIfCollected: true },
      ]);
    });

    it('전량 취소된 주문은 0 이다', async () => {
      sheetsByStatus.ACCEPT = [sheet(ORDER_A, BOX_A1, 'ACCEPT', [item(300000001, { cancelCount: 2 })])];

      const { snapshots } = await source.fetchOrdersInWindow(null);

      expect(snapshots[0].marketStock).toEqual([{ channelItemId: '300000001', unsettledQuantity: 0 }]);
    });

    it('즉시취소됐고 발주서도 사라진 주문은 취소로 끝난 주문으로 올린다 — 남긴 수량을 지울 근거가 이것뿐이다', async () => {
      instantCancels = [
        receipt('500000000000000004', ORDER_B, 'CANCEL_REQUEST', [{ vendorItemId: 300000003, cancelCount: 2 }]),
      ];

      const { snapshots, cancelledOrders } = await source.fetchOrdersInWindow(null);

      expect(snapshots).toEqual([]);
      expect(cancelledOrders).toEqual([
        expect.objectContaining({
          externalOrderId: ORDER_B,
          lines: [{ channelItemId: '300000003', unsettledQuantity: 0 }],
        }),
      ]);
    });
  });

  describe('상자마다 적힌 배송 메모를 주문 하나의 메모로 모은다', () => {
    const boxes = (first: string | null, second: string | null) => [
      sheet(ORDER_A, BOX_A1, 'ACCEPT', [item(300000001)], { parcelPrintMessage: first }),
      sheet(ORDER_A, BOX_A2, 'ACCEPT', [item(300000002)], { parcelPrintMessage: second }),
    ];
    const addressOf = async (sheets: unknown[]) => {
      singleSheets[ORDER_A] = sheets;
      return (await source.fetchOrder(ORDER_A))?.shippingAddress;
    };

    it('메모가 같으면 한 번만 싣는다', async () => {
      expect((await addressOf(boxes('문 앞', '문 앞')))?.deliveryNote).toBe('문 앞');
    });

    it('메모가 다르면 이어서 전부 싣는다', async () => {
      expect((await addressOf(boxes('문 앞', '경비실')))?.deliveryNote).toBe('문 앞 / 경비실');
    });

    it('첫 상자에 메모가 없어도 다른 상자의 메모를 싣는다', async () => {
      expect((await addressOf(boxes(null, '경비실')))?.deliveryNote).toBe('경비실');
    });

    it('어느 상자에도 메모가 없으면 칸을 두지 않는다', async () => {
      expect(await addressOf(boxes(null, ' '))).not.toHaveProperty('deliveryNote');
    });

    it('쿠팡이 상자를 다른 순서로 줘도 메모가 같다 — 순서만으로 주문 변경이 나가지 않는다', async () => {
      expect((await addressOf(boxes('문 앞', '경비실').reverse()))?.deliveryNote).toBe('문 앞 / 경비실');
    });

    it('메모만 다르면 배송지가 다르다고 경고하지 않는다', async () => {
      const warn = jest.spyOn(Logger.prototype, 'warn');
      await addressOf(boxes('문 앞', '경비실'));
      expect(warn).not.toHaveBeenCalled();
    });
  });

  describe('취소 접수 목록 오류 응답은 스캔 실패다', () => {
    it('code 가 200 이 아니면 throw 한다', async () => {
      getReturnRequests.mockResolvedValue({ code: 500, message: '서버 오류', data: [] });

      await expect(source.fetchOrdersInWindow(null)).rejects.toThrow(/500/);
    });

    it('data 가 없거나 배열이 아니면 throw 한다', async () => {
      getReturnRequests.mockResolvedValue({ code: 200, message: 'OK' });
      await expect(source.fetchOrdersInWindow(null)).rejects.toThrow(/배열/);

      getReturnRequests.mockResolvedValue({ code: 200, message: 'OK', data: { receipts: [] } });
      await expect(source.fetchOrdersInWindow(null)).rejects.toThrow(/배열/);
    });

    it('code 200 과 배열이면 그대로 읽는다', async () => {
      sheetsByStatus.INSTRUCT = [sheet(ORDER_A, BOX_A1, 'INSTRUCT', [item(300000001)])];
      getReturnRequests.mockImplementation((params: GetReturnRequestsParams) =>
        Promise.resolve({
          code: 200,
          message: 'OK',
          data:
            params.cancelType === 'CANCEL'
              ? []
              : [
                  receipt('500000000000000001', ORDER_A, 'RELEASE_STOP_UNCHECKED', [
                    { vendorItemId: 300000001, cancelCount: 1 },
                  ]),
                ],
        }),
      );

      const { snapshots } = await source.fetchOrdersInWindow(null);

      expect(snapshots[0].lifecycle.map((observation) => observation.eventKey)).toEqual([
        'cancel-request:500000000000000001',
      ]);
    });
  });

  describe('취소·반품된 주문의 단건 조회는 400 이다 (#1246)', () => {
    const badRequest = (message: string) =>
      Object.assign(new Error(`쿠팡 발주서 단건 조회 (orderId) 실패: 쿠팡 400: {"code":400,"message":"${message}"}`), {
        status: 400,
      });
    const cancelled = () => badRequest('해당 주문이 취소 또는 반품 되었습니다.');

    it('발주서가 없는 것으로 읽는다', async () => {
      getSingleOrderSheetByOrderId.mockRejectedValue(cancelled());

      await expect(source.fetchOrder(ORDER_A)).resolves.toBeNull();
    });

    describe('스캔에 없는 즉시취소 주문 (#2081)', () => {
      beforeEach(() => {
        instantCancels = [
          receipt('500000000000000004', ORDER_B, 'CANCEL_REQUEST', [{ vendorItemId: 300000003, cancelCount: 2 }]),
        ];
      });

      it('수집하지 않은 주문은 조회하지 않고 끝낸다', async () => {
        getSingleOrderSheetByOrderId.mockRejectedValue(cancelled());

        const { cancelledOrders, fetchFailures } = await source.fetchOrdersInWindow(null);

        expect(getSingleOrderSheetByOrderId).not.toHaveBeenCalled();
        expect(cancelledOrders?.map((order) => order.externalOrderId)).toEqual([ORDER_B]);
        expect(fetchFailures).toEqual([]);
      });

      it.each([
        ['400 이면', () => Promise.reject(cancelled())],
        ['비었으면', () => Promise.resolve({ data: [] })],
      ])('수집한 주문의 단건 조회가 %s 취소 접수의 내용으로 주문 취소를 낸다', async (_case, respond) => {
        collected.add(ORDER_B);
        getSingleOrderSheetByOrderId.mockImplementation(respond);

        const { cancelledOrders, fetchFailures } = await source.fetchOrdersInWindow(null);

        expect(fetchFailures).toEqual([]);
        expect(cancelledOrders).toEqual([
          {
            externalOrderId: ORDER_B,
            sourceUpdatedAt: NOW.toISOString(),
            lines: [{ channelItemId: '300000003', unsettledQuantity: 0 }],
            lifecycle: [
              expect.objectContaining({
                eventType: 'OrderCancelled',
                eventKey: 'cancelled',
                payload: expect.objectContaining({
                  cancelledBy: 'coupang',
                  cancelledAt: '2026-11-11T01:00:00.000Z',
                  refundRequired: false,
                }),
              }),
            ],
          },
        ]);
      });

      it('주문 취소를 이미 낸 주문은 다시 조회하지 않는다', async () => {
        collected.add(ORDER_B);
        cancelSent.add(ORDER_B);

        const { cancelledOrders } = await source.fetchOrdersInWindow(null);

        expect(getSingleOrderSheetByOrderId).not.toHaveBeenCalled();
        expect(cancelledOrders?.map((order) => order.externalOrderId)).toEqual([ORDER_B]);
      });

      it('다른 이유로 조회하지 못하면 취소로 읽지 않고 실패로 남긴다', async () => {
        collected.add(ORDER_B);
        getSingleOrderSheetByOrderId.mockRejectedValue(new Error('쿠팡 500: 점검'));

        const { cancelledOrders, fetchFailures } = await source.fetchOrdersInWindow(null);

        expect(cancelledOrders).toEqual([]);
        expect(fetchFailures.map((failure) => failure.externalOrderId)).toEqual([ORDER_B]);
      });

      it('출고중지요청이 함께 있으면 400 을 취소로 읽지 않고 실패로 남긴다 — 승인할 요청일 수 있다', async () => {
        collected.add(ORDER_B);
        stopRequests = [
          receipt('500000000000000005', ORDER_B, 'RELEASE_STOP_UNCHECKED', [
            { vendorItemId: 300000003, cancelCount: 1 },
          ]),
        ];
        getSingleOrderSheetByOrderId.mockRejectedValue(cancelled());

        const { cancelledOrders, fetchFailures } = await source.fetchOrdersInWindow(null);

        expect(cancelledOrders).toEqual([]);
        expect(fetchFailures.map((failure) => failure.externalOrderId)).toEqual([ORDER_B]);
      });
    });

    it('다른 400 은 던진다 — 틀린 주문번호를 취소로 읽지 않는다', async () => {
      getSingleOrderSheetByOrderId.mockRejectedValue(badRequest('다른 판매자의 주문입니다.'));

      await expect(source.fetchOrder(ORDER_A)).rejects.toThrow('다른 판매자의 주문');
    });
  });

  describe('fetchOrder', () => {
    it('단건 조회로 같은 스냅샷을 만든다', async () => {
      singleSheets[ORDER_A] = [sheet(ORDER_A, BOX_A1, 'ACCEPT', [item(300000001)])];

      const snapshot = await source.fetchOrder(ORDER_A);

      expect(snapshot?.externalOrderId).toBe(ORDER_A);
      expect(snapshot?.paymentState).toBe('accepted');
      expect(snapshot?.lines.map((line) => line.channelOrderItemId)).toEqual([`${ORDER_A}:300000001`]);
      expect(snapshot?.sourceUpdatedAt).toBe(NOW.toISOString());
    });

    it('상품준비중을 지난 주문은 우리가 수집한 주문일 때만 세라고 표시한다 — 밖에서 출고된 주문의 줄이 지워지는 근거다 (#1246)', async () => {
      singleSheets[ORDER_A] = [sheet(ORDER_A, BOX_A1, 'DEPARTURE', [item(300000001)])];

      const snapshot = await source.fetchOrder(ORDER_A);

      expect(snapshot?.marketStock).toEqual([
        { channelItemId: '300000001', unsettledQuantity: 2, onlyIfCollected: true },
      ]);
    });

    it('0건이면 null', async () => {
      await expect(source.fetchOrder(ORDER_A)).resolves.toBeNull();
    });

    it('같은 vendorItemId 두 줄이면 throw 한다 — 재처리도 추측하지 않는다', async () => {
      singleSheets[ORDER_A] = [
        sheet(ORDER_A, BOX_A1, 'ACCEPT', [item(300000001)]),
        sheet(ORDER_A, BOX_A2, 'ACCEPT', [item(300000001)]),
      ];

      await expect(source.fetchOrder(ORDER_A)).rejects.toThrow('같은 옵션 두 줄');
    });
  });
  describe('acknowledgeCollected — 수집이 커밋된 주문을 상품준비중으로', () => {
    const VENDOR = 'A00000000';
    const boxId = (n: number) => `1000000000000100${String(n).padStart(2, '0')}`;

    beforeEach(() => {
      process.env.COUPANG_VENDOR_ID = VENDOR;
    });

    it('결제완료 상자만 상품준비중으로 넘긴다', async () => {
      singleSheets[ORDER_A] = [
        sheet(ORDER_A, BOX_A1, 'ACCEPT', [item(300000001)]),
        sheet(ORDER_A, BOX_A2, 'INSTRUCT', [item(300000002)]),
      ];

      await source.acknowledgeCollected([ORDER_A]);

      expect(acknowledgeOrdersheets).toHaveBeenCalledTimes(1);
      expect(acknowledgeOrdersheets).toHaveBeenCalledWith({ vendorId: VENDOR, shipmentBoxIds: [BOX_A1] });
    });

    it('결제완료 상자가 없는 주문은 부르지 않는다', async () => {
      singleSheets[ORDER_A] = [sheet(ORDER_A, BOX_A1, 'INSTRUCT', [item(300000001)])];

      await source.acknowledgeCollected([ORDER_A]);

      expect(acknowledgeOrdersheets).not.toHaveBeenCalled();
    });

    it('상자를 50개씩 나눠 넘긴다', async () => {
      singleSheets[ORDER_A] = Array.from({ length: 51 }, (_, n) =>
        sheet(ORDER_A, boxId(n), 'ACCEPT', [item(300000001 + n)]),
      );

      await source.acknowledgeCollected([ORDER_A]);

      expect(acknowledgeOrdersheets).toHaveBeenCalledTimes(2);
      expect(acknowledgeOrdersheets.mock.calls[0][0].shipmentBoxIds).toHaveLength(50);
      expect(acknowledgeOrdersheets.mock.calls[1][0].shipmentBoxIds).toEqual([boxId(50)]);
    });

    it('succeed=false 는 resultCode·retryRequired 와 함께 warn 으로 남기고 throw 하지 않는다', async () => {
      const warn = jest.spyOn(Logger.prototype, 'warn');
      singleSheets[ORDER_A] = [sheet(ORDER_A, BOX_A1, 'ACCEPT', [item(300000001)])];
      acknowledgeOrdersheets.mockResolvedValue({
        responseCode: 1,
        responseList: [
          { shipmentBoxId: BOX_A1, succeed: false, resultCode: 'ERROR_X', retryRequired: true, resultMessage: '실패' },
        ],
      });

      await expect(source.acknowledgeCollected([ORDER_A])).resolves.toBeUndefined();

      const message = warn.mock.calls.map((call) => String(call[0])).join('\n');
      expect(message).toContain(BOX_A1);
      expect(message).toContain('ERROR_X');
      expect(message).toContain('retryRequired=true');
    });

    it('판매자 ID 가 없으면 error 로 남기고 아무것도 부르지 않는다', async () => {
      delete process.env.COUPANG_VENDOR_ID;
      const error = jest.spyOn(Logger.prototype, 'error');

      await source.acknowledgeCollected([ORDER_A]);

      expect(error).toHaveBeenCalled();
      expect(getSingleOrderSheetByOrderId).not.toHaveBeenCalled();
      expect(acknowledgeOrdersheets).not.toHaveBeenCalled();
    });

    it('한 주문의 조회가 실패해도 다음 주문은 계속 넘기고, 끝에 throw 한다', async () => {
      singleSheets[ORDER_B] = [sheet(ORDER_B, BOX_B1, 'ACCEPT', [item(300000003)])];
      getSingleOrderSheetByOrderId.mockImplementationOnce(() => Promise.reject(new Error('boom')));

      await expect(source.acknowledgeCollected([ORDER_A, ORDER_B])).rejects.toThrow('boom');

      expect(acknowledgeOrdersheets).toHaveBeenCalledWith({ vendorId: VENDOR, shipmentBoxIds: [BOX_B1] });
    });
  });
});
