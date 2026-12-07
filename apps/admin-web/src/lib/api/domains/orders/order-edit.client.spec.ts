jest.mock('@/const', () => ({ ALMONDYOUNG_API_BASE_URL: '/core' }));
jest.mock('../../client', () => ({ client: { post: jest.fn() } }));

import { client } from '../../client';
import {
  orderEditClient,
  type RecipientEditApplyCommand,
} from './order-edit.client';

const mocked = jest.mocked(client);
const edit = { kind: 'recipient' as const, entrancePassword: '#9999' };

describe('orderEditClient recipient', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mocked.post.mockResolvedValue({ data: { kind: 'recipient' } });
  });

  it('미리보기에는 편집 본문만 보내고 멱등 키를 만들지 않는다', async () => {
    const body = { salesOrderId: 'order-id', edit };

    await orderEditClient.previewRecipient(body);

    expect(mocked.post).toHaveBeenCalledWith('/core/order-edits/preview', body);
  });

  it('재시도에서도 같은 적용 본문과 Idempotency-Key를 보낸다', async () => {
    const command: RecipientEditApplyCommand = {
      data: {
        salesOrderId: 'order-id',
        edit,
        previewToken: 'token',
        reason: '고객 요청',
      },
      idempotencyKey: '4e8e3b7f-37df-41fb-a084-47915ba7b6cf',
      fulfillmentOrderId: 'fo-id',
    };

    await orderEditClient.applyRecipient(command);
    await orderEditClient.applyRecipient(command);

    expect(mocked.post).toHaveBeenNthCalledWith(
      1,
      '/core/order-edits',
      command.data,
      {
        headers: { 'Idempotency-Key': command.idempotencyKey },
      }
    );
    expect(mocked.post).toHaveBeenNthCalledWith(
      2,
      '/core/order-edits',
      command.data,
      {
        headers: { 'Idempotency-Key': command.idempotencyKey },
      }
    );
    expect(command.data).not.toHaveProperty('fulfillmentOrderId');
  });
});
