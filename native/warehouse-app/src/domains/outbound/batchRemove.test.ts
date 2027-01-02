import { describe, expect, it, vi } from 'vitest';
import { type ApiClient } from '../../core/data/httpClient';
import { excludeFromBatch, removeBoxFromBatch } from './batchRemove';
import type { ShipmentByWaybill } from './types';

function fakeApi(
  handler: (o: { method?: string; path: string; body?: unknown }) => unknown
) {
  const calls: Array<{ method: string; path: string; body?: unknown }> = [];
  const api: ApiClient = {
    request: (async (o: { method?: string; path: string; body?: unknown }) => {
      calls.push({ method: o.method ?? 'GET', path: o.path, body: o.body });
      return handler(o);
    }) as ApiClient['request'],
  };
  return { api, calls };
}

describe('removeBoxFromBatch', () => {
  const found = (over: Partial<ShipmentByWaybill> = {}): ShipmentByWaybill => ({
    shipmentId: 's-1',
    batchId: 'b-1',
    workItemId: 'wi-1',
    warehouseId: 'wh',
    trackingNo: '1',
    carrier: 'HANJIN',
    waybillStatus: 'registered',
    shipmentStatus: 'planned',
    workItemStatus: 'queued',
    recipientMasked: '',
    lines: [],
    labelState: 'current',
    labelChanges: [],
    labelIssue: null,
    removals: [],
    exitTo: null,
    ...over,
  });

  it('담은 상품이 있으면 빼는 중 — 다시 읽은 상자를 넘겨 뺄 상품 화면으로 보낸다', async () => {
    let reads = 0;
    const { api } = fakeApi((o) => {
      if (o.method === 'DELETE')
        return {
          operationId: 'op',
          workItem: { id: 'wi-1', status: 'withdrawing' },
        };

      reads += 1;

      return reads === 1
        ? found()
        : found({ labelState: 'withdrawing', workItemStatus: 'withdrawing' });
    });
    const outcome = await removeBoxFromBatch(
      { api, newKey: () => 'k' },
      { batchId: 'b-1', warehouseId: 'wh', trackingNo: '1', reason: 'x' }
    );
    expect(outcome).toEqual({
      kind: 'withdrawing',
      message: '담은 상품이 있어 빼는 중이에요. 뺄 상품 화면으로 갈게요.',
      shipment: found({
        labelState: 'withdrawing',
        workItemStatus: 'withdrawing',
      }),
    });
  });

  it('이미 빼는 중인 상자면 DELETE 없이 뺄 상품 화면으로 보낸다', async () => {
    const withdrawing = found({
      labelState: 'withdrawing',
      workItemStatus: 'withdrawing',
    });
    const { api, calls } = fakeApi(() => withdrawing);
    const outcome = await removeBoxFromBatch(
      { api, newKey: () => 'k' },
      { batchId: 'b-1', warehouseId: 'wh', trackingNo: '1', reason: 'x' }
    );
    expect(outcome).toEqual({
      kind: 'withdrawing',
      message: '담은 상품이 있어 빼는 중이에요. 뺄 상품 화면으로 갈게요.',
      shipment: withdrawing,
    });
    expect(calls.map((c) => c.method)).toEqual(['GET']);
  });

  it('송장번호로 상자를 찾아 사유와 함께 뺀다', async () => {
    const { api, calls } = fakeApi((o) =>
      o.path.startsWith('/shipments/by-waybill') ? found() : {}
    );
    const outcome = await removeBoxFromBatch(
      { api, newKey: () => 'k' },
      {
        batchId: 'b-1',
        warehouseId: 'wh',
        trackingNo: '1',
        reason: '고객 요청',
      }
    );
    expect(calls[1]).toEqual({
      method: 'DELETE',
      path: '/outbound-batches/b-1/shipments/s-1',
      body: { reason: '고객 요청' },
    });
    expect(outcome).toEqual({
      kind: 'removed',
      message: '상자를 뺐어요. 이 상자의 송장은 버려 주세요.',
    });
  });

  it('다른 배치의 상자면 보내지 않는다', async () => {
    const { api, calls } = fakeApi(() => found({ batchId: 'b-2' }));
    const outcome = await removeBoxFromBatch(
      { api, newKey: () => 'k' },
      { batchId: 'b-1', warehouseId: 'wh', trackingNo: '1', reason: 'x' }
    );
    expect(outcome).toEqual({
      kind: 'blocked',
      message:
        '이 배치에 있는 상자가 아니에요. 방금 뺐다면 이미 빠진 상태예요.',
    });
    expect(calls).toHaveLength(1);
  });

  it('빼는 응답을 잃고 다시 보내면(이미 빠져 작업 항목이 없다) DELETE 없이 «이미 빠진 상태» 를 알린다', async () => {
    const { api, calls } = fakeApi(() =>
      found({ batchId: null, workItemId: null, workItemStatus: null })
    );
    const outcome = await removeBoxFromBatch(
      { api, newKey: () => 'k' },
      { batchId: 'b-1', warehouseId: 'wh', trackingNo: '1', reason: 'x' }
    );
    expect(outcome).toEqual({
      kind: 'blocked',
      message:
        '이 배치에 있는 상자가 아니에요. 방금 뺐다면 이미 빠진 상태예요.',
    });
    expect(calls.map((c) => c.method)).toEqual(['GET']);
  });
});

describe('excludeFromBatch', () => {
  it('사유를 다듬어 DELETE 로 보낸다 — 멱등 키와 함께', async () => {
    const request = vi.fn(async () => ({
      workItem: { status: 'withdrawing' },
    }));
    await excludeFromBatch({ request } as never, {
      batchId: 'b-1',
      shipmentId: 's-1',
      reason: ' station_withdraw_command ',
      idempotencyKey: 'k-1',
    });
    expect(request).toHaveBeenCalledWith({
      method: 'DELETE',
      path: '/outbound-batches/b-1/shipments/s-1',
      body: { reason: 'station_withdraw_command' },
      idempotencyKey: 'k-1',
    });
  });
});
