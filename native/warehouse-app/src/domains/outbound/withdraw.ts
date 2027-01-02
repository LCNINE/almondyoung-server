import { ApiError, type ApiClient } from '../../core/data/httpClient';
import type { ShipmentByWaybill, WithdrawalRemoval } from './types';

export interface RemovalResult {
  removedQty: number;
  /** 방금 바구니로 뺀 상품 이름 — 옛 core 에는 없다 */
  removedSkuName?: string;
  exited: boolean;
  exitTo: 'draft' | 'canceled' | null;
  removals: WithdrawalRemoval[];
}

export const TAKEN_BY_OTHER_MESSAGE =
  '다른 사람이 이미 뺐어요. 남은 상품만 빼 주세요.';
export const DRAINED_BY_OTHER_MESSAGE =
  '다른 사람이 이 상자를 이미 다 뺐어요. 이 상품은 바구니에 넣지 마세요.';

const RACE_CODES = new Set(['REMOVAL_NOT_PENDING', 'SHIPMENT_NOT_WITHDRAWING']);

const boxQtyOf = (removals: readonly WithdrawalRemoval[]) =>
  removals.reduce((sum, removal) => sum + removal.boxQty, 0);

export async function explainRemovalConflict(
  api: ApiClient,
  input: {
    trackingNo: string;
    warehouseId: string;
    before: WithdrawalRemoval[];
    skuId: string | null;
    error: unknown;
  }
): Promise<{
  kind: 'drained' | 'taken';
  message: string;
  removals: WithdrawalRemoval[];
} | null> {
  if (
    !(input.error instanceof ApiError) ||
    input.error.status !== 409 ||
    !RACE_CODES.has(input.error.code ?? '')
  )
    return null;

  const qs = new URLSearchParams({ trackingNo: input.trackingNo });
  if (input.warehouseId) qs.set('warehouseId', input.warehouseId);
  let fresh: ShipmentByWaybill;
  try {
    fresh = await api.request<ShipmentByWaybill>({
      path: `/shipments/by-waybill?${qs.toString()}`,
    });
  } catch {
    return null;
  }

  if (fresh.labelState !== 'withdrawing')
    return {
      kind: 'drained',
      message: DRAINED_BY_OTHER_MESSAGE,
      removals: fresh.removals,
    };

  const ofSku = (removals: readonly WithdrawalRemoval[]) =>
    boxQtyOf(removals.filter((removal) => removal.skuId === input.skuId));

  if (input.skuId !== null && ofSku(fresh.removals) < ofSku(input.before))
    return {
      kind: 'taken',
      message: TAKEN_BY_OTHER_MESSAGE,
      removals: fresh.removals,
    };

  return null;
}

/** 빼는 박스에서 상품 하나를 되돌림 바구니로(스펙 §8). 스캔 한 번 = 하나 — 멱등 키는 스캔 큐의 사건 id 다. */
export function removeToReturnBin(
  api: ApiClient,
  input: { shipmentId: string; barcode: string; idempotencyKey: string }
): Promise<RemovalResult> {
  return api.request<RemovalResult>({
    method: 'POST',
    path: `/shipments/${input.shipmentId}/return-bin-removals`,
    body: { barcode: input.barcode, quantity: 1 },
    idempotencyKey: input.idempotencyKey,
  });
}

/** 화면 줄 — 박스 몫과 카트 몫(토탈피킹, 분류대에서 뺀다)을 따로. */
export function withdrawalRows(removals: WithdrawalRemoval[]): Array<{
  key: string;
  label: string;
  locationCode: string;
  skuName: string;
  qty: number;
  onCart: boolean;
}> {
  return removals.flatMap((removal) => {
    const { locationCode, skuName } = removal;
    const label = `[${locationCode}] ${skuName}`;
    const base = `${removal.shipmentLineId}|${removal.sourceLocationId}`;
    const row = { label, locationCode, skuName };

    return [
      ...(removal.boxQty > 0
        ? [{ ...row, key: `${base}|box`, qty: removal.boxQty, onCart: false }]
        : []),
      ...(removal.cartQty > 0
        ? [{ ...row, key: `${base}|cart`, qty: removal.cartQty, onCart: true }]
        : []),
    ];
  });
}
