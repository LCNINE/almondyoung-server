import { client } from '../../client';
import { stocksClient } from './stocks.client';

jest.mock('@/const', () => ({
  ALMONDYOUNG_API_BASE_URL: 'http://test.invalid',
}));
jest.mock('../../client', () => ({
  client: { delete: jest.fn().mockResolvedValue({ data: {} }) },
}));

it.each([null, 'edit-1', undefined])(
  '기록 취소는 화면에서 본 마지막 수정(%s)을 본문에 싣는다',
  async (lastEditId) => {
    await stocksClient.cancelStockEvent({ eventId: 'e-1', lastEditId });

    const [url, config] = jest.mocked(client.delete).mock.lastCall ?? [];

    expect(url).toMatch(/\/stocks\/events\/e-1\/cancel$/);
    expect(config?.data).toEqual({ lastEditId });
  }
);
