import { describe, expect, it } from 'vitest';
import type { BatchLabelState } from '../../domains/outbound/waybillLabel';
import { attentionItems } from './workCounts';

function labelState(over: Partial<BatchLabelState>): BatchLabelState {
  return {
    shipmentId: 's',
    workItemId: 'wi',
    state: 'current',
    changes: [],
    issue: null,
    ...over,
  };
}

describe('attentionItems', () => {
  it('취소 대기를 먼저, 그다음 빼는 중, 채우기, 마지막에 CS 출력 요청', () => {
    const states = [
      labelState({
        shipmentId: 's-2',
        trackingNo: '2',
        state: 'withdrawing',
        cancelPending: false,
      }),
      labelState({
        shipmentId: 's-1',
        trackingNo: '1',
        state: 'withdrawing',
        cancelPending: true,
      }),
      labelState({
        shipmentId: 's-3',
        trackingNo: '3',
        state: 'current',
        cancelPending: false,
      }),
    ];

    expect(attentionItems(states, 2, 1)).toEqual([
      { kind: 'cancel', shipmentId: 's-1', trackingNo: '1' },
      { kind: 'short', shipmentId: 's-2', trackingNo: '2' },
      { kind: 'refill', count: 2 },
      { kind: 'print', count: 1 },
    ]);
  });

  it('같은 종류 안에서는 송장 번호 순', () => {
    const states = [
      labelState({ shipmentId: 'b', trackingNo: '20', state: 'withdrawing' }),
      labelState({ shipmentId: 'a', trackingNo: '10', state: 'withdrawing' }),
    ];

    expect(
      attentionItems(states, 0, 0).map(
        (item) => 'trackingNo' in item && item.trackingNo
      )
    ).toEqual(['10', '20']);
  });

  it('빼는 중이 아니어도 취소 대기면 먼저 볼 것에 넣는다', () => {
    const states = [
      labelState({
        shipmentId: 's-9',
        trackingNo: '9',
        state: 'never_printed',
        cancelPending: true,
      }),
    ];

    expect(attentionItems(states, 0, 0)).toEqual([
      { kind: 'cancel', shipmentId: 's-9', trackingNo: '9' },
    ]);
  });

  it('출력 요청을 확인하지 못해도 다른 급한 일을 남긴다', () => {
    const states = [
      labelState({ shipmentId: 's-9', trackingNo: '9', cancelPending: true }),
    ];

    expect(attentionItems(states, 0, null)).toEqual([
      { kind: 'cancel', shipmentId: 's-9', trackingNo: '9' },
      { kind: 'print', count: null },
    ]);
  });

  it('급한 일이 없으면 빈 목록', () => {
    expect(attentionItems([], 0, 0)).toEqual([]);
  });
});
