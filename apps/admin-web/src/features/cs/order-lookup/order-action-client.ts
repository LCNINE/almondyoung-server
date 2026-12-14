import { ALMONDYOUNG_API_BASE_URL } from '@/const';
import { client } from '@/lib/api/client';

type OrderActionEdit = { kind: string };
type OrderActionApplyBody<Edit extends OrderActionEdit> = {
  salesOrderId: string;
  edit: Edit;
  previewToken: string;
  reason: string;
};

/** Transport only. Recovery storage belongs to each kind, never to this shared client. */
export const orderActionClient = {
  preview<Edit extends OrderActionEdit>(salesOrderId: string, edit: Edit) {
    return client.post<unknown>(
      `${ALMONDYOUNG_API_BASE_URL}/order-edits/preview`,
      { salesOrderId, edit },
      { timeout: 10_000 }
    );
  },

  apply<Edit extends OrderActionEdit>(
    body: OrderActionApplyBody<Edit>,
    key: string
  ) {
    return client.post<unknown>(
      `${ALMONDYOUNG_API_BASE_URL}/order-edits`,
      body,
      {
        headers: { 'Idempotency-Key': key },
        timeout: 10_000,
      }
    );
  },

  outcome(kind: string, salesOrderId: string, key: string) {
    return client.post<unknown>(
      `${ALMONDYOUNG_API_BASE_URL}/order-edits/outcome`,
      { salesOrderId, kind },
      { headers: { 'Idempotency-Key': key }, timeout: 10_000 }
    );
  },
};
