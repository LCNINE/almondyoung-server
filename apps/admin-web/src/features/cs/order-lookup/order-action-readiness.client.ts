import { ALMONDYOUNG_API_BASE_URL } from '@/const';
import { client } from '@/lib/api/client';

export type OrderReadinessAction =
  | 'cancel'
  | 'recipient'
  | 'line_composition'
  | 'send_extra';

export type ActionReadiness = {
  state: 'can_start' | 'blocked' | 'hidden';
  reasonCode: string | null;
  reasonMessage?: string;
  requiredPermissions: string[];
};

export type OrderActionReadiness = {
  salesOrderId: string;
  checkedAt: string;
  actions: Record<OrderReadinessAction, ActionReadiness>;
  shipHold: Array<{ shipmentId: string } & ActionReadiness>;
};

export type OrderActionReadinessView =
  | { state: 'loading' }
  | { state: 'error'; retry: () => void }
  | { state: 'ready'; data: OrderActionReadiness };

export const orderActionReadinessKey = (salesOrderId: string) =>
  ['order-action-readiness', salesOrderId] as const;

export async function readOrderActionReadiness(
  salesOrderId: string
): Promise<OrderActionReadiness> {
  const response = await client.get<OrderActionReadiness>(
    `${ALMONDYOUNG_API_BASE_URL}/order-edits/${encodeURIComponent(salesOrderId)}/readiness`,
    { timeout: 10_000 }
  );

  return response.data;
}
