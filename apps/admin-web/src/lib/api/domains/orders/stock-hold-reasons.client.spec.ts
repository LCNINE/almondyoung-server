import { client } from '../../client';
import { readStockHoldReasons } from './stock-hold-reasons.client';

jest.mock('../../client', () => ({ client: { get: jest.fn() } }));

const get = client.get as jest.Mock;

beforeEach(() => get.mockReset());

it('선택한 상자·FO만 no-store·재시도 없이 읽는다', async () => {
  const response = {
    shipmentId: 'shipment-1',
    fulfillmentOrderId: 'fo-1',
    items: [],
    order: { holdReason: null, holdUntil: null, holdSetAt: null },
  };
  const controller = new AbortController();
  get.mockResolvedValue({ data: response });

  await expect(
    readStockHoldReasons('shipment-1', 'fo-1', controller.signal)
  ).resolves.toBe(response);
  expect(get).toHaveBeenCalledWith(
    expect.stringContaining('/shipments/shipment-1/stock-hold/reasons/fo-1'),
    expect.objectContaining({
      signal: controller.signal,
      retry: 0,
      headers: { 'Cache-Control': 'no-store' },
    })
  );
});

it('다른 상자 또는 FO의 응답은 표시 계층에 전달하지 않는다', async () => {
  get.mockResolvedValue({
    data: {
      shipmentId: 'shipment-1',
      fulfillmentOrderId: 'fo-other',
      items: [],
      order: { holdReason: null },
    },
  });

  await expect(
    readStockHoldReasons('shipment-1', 'fo-1', new AbortController().signal)
  ).rejects.toThrow('Invalid stock hold reason response');
});

it('예상 밖 사유 형상은 화면에 전달하지 않는다', async () => {
  get.mockResolvedValue({
    data: {
      shipmentId: 'shipment-1',
      fulfillmentOrderId: 'fo-1',
      items: [null],
      order: { holdReason: null },
    },
  });

  await expect(
    readStockHoldReasons('shipment-1', 'fo-1', new AbortController().signal)
  ).rejects.toThrow('Invalid stock hold reason response');
});
