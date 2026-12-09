jest.mock('@/const', () => ({ ALMONDYOUNG_API_BASE_URL: '/core' }));
jest.mock('../../client', () => ({ client: { post: jest.fn() } }));

import { client } from '../../client';
import { readOrderEditOutcome } from './order-edit-outcome.client';

describe('readOrderEditOutcome', () => {
  it('원 키를 헤더에만 두고 주문·종류만 본문에 보낸다', async () => {
    const response = { state: 'unknown', amendmentId: null };
    jest.mocked(client.post).mockResolvedValue({ data: response });

    await expect(
      readOrderEditOutcome({
        salesOrderId: 'order-id',
        kind: 'recipient',
        idempotencyKey: 'key-in-memory',
      })
    ).resolves.toEqual(response);

    expect(client.post).toHaveBeenCalledWith(
      '/core/order-edits/outcome',
      { salesOrderId: 'order-id', kind: 'recipient' },
      {
        headers: {
          'Idempotency-Key': 'key-in-memory',
        },
      }
    );
  });
});
