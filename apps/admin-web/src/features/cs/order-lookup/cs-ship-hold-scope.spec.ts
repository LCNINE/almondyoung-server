import { orders } from '@/lib/api/domains/orders';
import { readCsShipHoldScope } from './cs-ship-hold-scope';

jest.mock('@/lib/api/domains/orders', () => ({
  orders: {
    fulfillmentOrder: {
      getStockHoldCurrent: jest.fn(),
      getOne: jest.fn(),
      getShipments: jest.fn(),
    },
  },
}));

const api = orders.fulfillmentOrder;

beforeEach(() => {
  jest.clearAllMocks();

  (api.getStockHoldCurrent as jest.Mock).mockResolvedValue({
    shipmentId: 'box-1',
    status: 'draft',
    items: [],
    orders: [
      { id: 'fo-1', holdUntil: null },
      { id: 'fo-2', holdUntil: null },
    ],
  });
  (api.getOne as jest.Mock).mockImplementation(async (id: string) => ({
    id,
    salesOrderId: id === 'fo-1' ? 'so-1' : 'so-2',
    displayOrderNo: id === 'fo-1' ? 'AY-1' : 'AY-2',
  }));
  (api.getShipments as jest.Mock).mockImplementation(async (id: string) =>
    id === 'fo-1'
      ? [
          {
            id: 'box-1',
            status: 'draft',
            supplierId: null,
            warehouseId: 'wh',
            recoveryCode: null,
          },
          {
            id: 'box-2',
            status: 'draft',
            supplierId: null,
            warehouseId: 'wh',
            recoveryCode: null,
          },
          { id: 'old-box', status: 'superseded' },
        ]
      : [
          {
            id: 'box-1',
            status: 'draft',
            supplierId: null,
            warehouseId: 'wh',
            recoveryCode: null,
          },
          {
            id: 'box-3',
            status: 'draft',
            supplierId: null,
            warehouseId: 'wh',
            recoveryCode: null,
          },
        ]
  );
});

it('창을 열 때 선택 상자에 닿은 FO와 활성 상자를 중복 없이 세고 다른 주문번호를 보여 준다', async () => {
  const result = await readCsShipHoldScope('box-1', 'so-1');

  expect(api.getStockHoldCurrent).toHaveBeenCalledTimes(1);
  expect(api.getOne).toHaveBeenCalledTimes(2);
  expect(api.getShipments).toHaveBeenCalledTimes(2);
  expect(result).toMatchObject({
    fulfillmentOrderCount: 2,
    boxCount: 3,
    otherOrderNos: ['AY-2'],
    activeHoldCount: 0,
    hasUnshipped: true,
    hasProgressed: false,
    allDraft: true,
    blockReason: null,
  });
});

it.each([
  [{ supplierId: 'supplier-1' }, 'supplier'],
  [{ status: 'planned' }, 'in_progress'],
] as const)(
  '이미 읽은 상자 정보 %j로 거절 이유를 구별한다',
  async (change, expected) => {
    (api.getShipments as jest.Mock).mockResolvedValue([
      {
        id: 'box-1',
        status: 'draft',
        supplierId: null,
        warehouseId: 'wh',
        recoveryCode: null,
        ...change,
      },
    ]);

    const result = await readCsShipHoldScope('box-1', 'so-1');

    expect(result.allDraft).toBe(false);
    expect(result.blockReason).toBe(expected);
  }
);

it('범위 안에 출고된 상자와 안 나간 상자가 섞여 있으면 해제 범위를 구별한다', async () => {
  (api.getShipments as jest.Mock).mockImplementation(async (id: string) =>
    id === 'fo-1'
      ? [{ id: 'box-1', status: 'draft' }]
      : [
          { id: 'box-1', status: 'draft' },
          { id: 'box-3', status: 'shipped' },
        ]
  );
  (api.getStockHoldCurrent as jest.Mock).mockResolvedValue({
    shipmentId: 'box-1',
    status: 'draft',
    items: [],
    orders: [
      { id: 'fo-1', holdUntil: '2099-01-01T00:00:00.000Z' },
      { id: 'fo-2', holdUntil: null },
    ],
  });

  const result = await readCsShipHoldScope('box-1', 'so-1');

  expect(result.hasUnshipped).toBe(true);
  expect(result.hasProgressed).toBe(true);
  expect(result.activeHoldCount).toBe(1);
});

it('범위 조회 중 하나라도 실패하면 부분 범위를 정상으로 돌려주지 않는다', async () => {
  (api.getShipments as jest.Mock).mockRejectedValueOnce(new Error('network'));

  await expect(readCsShipHoldScope('box-1', 'so-1')).rejects.toThrow();
});

it('선택 상자가 현재 범위에서 사라졌으면 낡은 범위로 진행하지 않는다', async () => {
  (api.getShipments as jest.Mock).mockResolvedValue([]);

  await expect(readCsShipHoldScope('box-1', 'so-1')).rejects.toThrow();
});

it('화면의 날짜-주문번호와 무관하게 단일 주문의 자기 번호를 빼고 null 판매주문 ID는 남긴다', async () => {
  (api.getStockHoldCurrent as jest.Mock).mockResolvedValue({
    shipmentId: 'box-1',
    orders: [{ id: 'fo-1', holdUntil: null }],
  });
  (api.getOne as jest.Mock).mockResolvedValueOnce({
    id: 'fo-1',
    salesOrderId: 'so-1',
    displayOrderNo: '3900',
  });

  expect((await readCsShipHoldScope('box-1', 'so-1')).otherOrderNos).toEqual(
    []
  );

  (api.getOne as jest.Mock).mockResolvedValueOnce({
    id: 'fo-1',
    salesOrderId: null,
    displayOrderNo: '3900',
  });
  expect((await readCsShipHoldScope('box-1', 'so-1')).otherOrderNos).toEqual([
    '3900',
  ]);
});
