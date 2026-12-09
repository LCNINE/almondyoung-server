import { ALMONDYOUNG_API_BASE_URL } from '@/const';
import { client } from '../../client';

export type OrderEditOutcomeKind =
  | 'allocation_tier'
  | 'line_composition'
  | 'split_unreserved'
  | 'split'
  | 'direct_delivery'
  | 'direct_delivery_dispatch'
  | 'direct_delivery_return'
  | 'recipient'
  | 'consolidate'
  | 'cancel'
  | 'send_extra';

export interface OrderEditOutcome {
  state: 'unknown' | 'pending' | 'applied';
  amendmentId: string | null;
}

/** 화면 메모리에 남은 원 키만 사용한다. unknown은 미실행의 증거가 아니다. */
export async function readOrderEditOutcome(input: {
  salesOrderId: string;
  kind: OrderEditOutcomeKind;
  idempotencyKey: string;
}): Promise<OrderEditOutcome> {
  const { salesOrderId, kind, idempotencyKey } = input;
  const response = await client.post(
    `${ALMONDYOUNG_API_BASE_URL}/order-edits/outcome`,
    { salesOrderId, kind },
    {
      headers: {
        'Idempotency-Key': idempotencyKey,
      },
    }
  );

  return response.data;
}
