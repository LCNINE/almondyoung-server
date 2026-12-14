import { describe, expect, it } from 'vitest';
import {
  batchRowOf,
  cancelWaitCount,
  outboundTotals,
  putawayTotals,
  returnTotals,
} from './homeStats';
import type { PutawayPendingItem } from '../../domains/inbound/types';
import type { ReceivingItem } from '../../domains/customer-returns/types';
import type { BatchLabelState } from '../../domains/outbound/waybillLabel';

const item = (status: string) => ({ id: status, shipmentId: status, status });

describe('batchRowOf', () => {
  it('빠진 상자는 세지 않고, 출고한 상자 수로 상태를 정한다', () => {
    expect(batchRowOf('b1', [item('queued'), item('excluded')])).toEqual({
      id: 'b1',
      done: 0,
      total: 1,
      status: '검수 대기',
    });
    expect(batchRowOf('b1', [item('completed'), item('queued')]).status).toBe(
      '검수 중'
    );
    expect(batchRowOf('b1', [item('completed'), item('excluded')]).status).toBe(
      '출고 완료'
    );
  });
});

describe('outboundTotals', () => {
  it('배치를 더해 퍼센트를 낸다', () => {
    expect(
      outboundTotals([
        batchRowOf('a', [item('completed'), item('queued')]),
        batchRowOf('b', [item('queued'), item('queued')]),
      ])
    ).toEqual({ shipped: 1, planned: 4, pct: 25 });
  });

  it('오늘 배치가 없으면 0%', () => {
    expect(outboundTotals([])).toEqual({ shipped: 0, planned: 0, pct: 0 });
  });
});

it('취소 대기는 취소 표시가 붙은 상자만 센다', () => {
  expect(
    cancelWaitCount([
      { cancelPending: true },
      { cancelPending: false },
      {},
    ] as BatchLabelState[])
  ).toBe(1);
});

it('적치 대기는 수량을 더하고 상품 종류는 SKU 로 센다', () => {
  const p = (skuId: string, pendingQty: number) =>
    ({ skuId, pendingQty }) as PutawayPendingItem;
  expect(putawayTotals([p('s1', 3), p('s1', 2), p('s2', 4)])).toEqual({
    qty: 9,
    kinds: 2,
  });
});

it('반품은 도착 처리 전·일부 도착은 도착 대기, 다 도착하면 검수 대기', () => {
  const r = (stage: ReceivingItem['stage']) => ({ stage }) as ReceivingItem;
  expect(returnTotals([r('awaiting'), r('partial'), r('ready')])).toEqual({
    arrive: 2,
    inspect: 1,
  });
});
