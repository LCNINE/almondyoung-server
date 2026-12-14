import type { ApiClient } from '../../core/data/httpClient';
import { errorMessage } from '../../core/data/errorMessage';
import type { ShipmentByWaybill } from './types';

export type RemoveOutcome =
  | { kind: 'removed' | 'blocked'; message: string }
  | { kind: 'withdrawing'; message: string; shipment: ShipmentByWaybill };

/** DELETE /outbound-batches/:batchId/shipments/:shipmentId — 시작된 배치에서 박스를 뺀다. 담은 상품이 있으면 서버가 «빼는 중» 으로 둔다(스펙 §8) */
export function excludeFromBatch(
  api: ApiClient,
  input: {
    batchId: string;
    shipmentId: string;
    reason: string;
    idempotencyKey: string;
  }
): Promise<{ workItem?: { status?: string } }> {
  return api.request<{ workItem?: { status?: string } }>({
    method: 'DELETE',
    path: `/outbound-batches/${input.batchId}/shipments/${input.shipmentId}`,
    body: { reason: input.reason.trim() },
    idempotencyKey: input.idempotencyKey,
  });
}

const NOT_IN_THIS_BATCH =
  '이 배치에 있는 상자가 아니에요. 방금 뺐다면 이미 빠진 상태예요.';
const WITHDRAWING_MESSAGE =
  '담은 상품이 있어 빼는 중이에요. 뺄 상품 화면으로 갈게요.';

/**
 * 「박스 빼기」(스펙 §8). 담은 상품이 있으면 «빼는 중» 으로 남는다(PR 3). 시작된 배치의 박스는 송장이 늘 있으므로 송장번호로 찾는다.
 * 서버가 집은 몫을 확인한다 — 앱은 거절 문구만 보여 준다.
 */
export async function removeBoxFromBatch(
  deps: { api: ApiClient; newKey: () => string },
  input: {
    batchId: string;
    warehouseId: string;
    trackingNo: string;
    reason: string;
  }
): Promise<RemoveOutcome> {
  try {
    const qs = new URLSearchParams({
      trackingNo: input.trackingNo.trim(),
      warehouseId: input.warehouseId,
    });
    const found = await deps.api.request<ShipmentByWaybill>({
      path: `/shipments/by-waybill?${qs.toString()}`,
    });
    // 빼는 응답을 잃고 다시 스캔하면 박스는 이미 빠져 이 배치에 없다 — 같은 문구가 그 경우도 알려 준다.
    if (found.batchId !== input.batchId || !found.workItemId)
      return { kind: 'blocked', message: NOT_IN_THIS_BATCH };

    if (found.labelState === 'withdrawing')
      return {
        kind: 'withdrawing',
        message: WITHDRAWING_MESSAGE,
        shipment: found,
      };

    const result = await excludeFromBatch(deps.api, {
      batchId: input.batchId,
      shipmentId: found.shipmentId,
      reason: input.reason,
      idempotencyKey: deps.newKey(),
    });
    // 담은 상품이 있으면 서버는 박스를 «빼는 중» 으로 둔다 — 상품이 바구니에 다 들어가야 빠진다(스펙 §8).
    if (result?.workItem?.status === 'withdrawing') {
      const qs = new URLSearchParams({
        trackingNo: input.trackingNo.trim(),
        warehouseId: input.warehouseId,
      });
      const shipment = await deps.api.request<ShipmentByWaybill>({
        path: `/shipments/by-waybill?${qs.toString()}`,
      });

      return { kind: 'withdrawing', message: WITHDRAWING_MESSAGE, shipment };
    }
    return {
      kind: 'removed',
      message: '상자를 뺐어요. 이 상자의 송장은 버려 주세요.',
    };
  } catch (error) {
    return { kind: 'blocked', message: errorMessage(error, 'outbound') };
  }
}
