import { stateReasonOf } from './settle-cause';

describe('맞춘 까닭의 state_reason', () => {
  it('까닭마다 alloc:<kind>:<id> 꼴이다', () => {
    expect(stateReasonOf({ kind: 'ledger', eventId: 'e1' })).toBe('alloc:ledger:e1');
    expect(stateReasonOf({ kind: 'tier-change', changeId: 'c1' })).toBe('alloc:tier-change:c1');
    expect(stateReasonOf({ kind: 'bulk', runId: 'spec' })).toBe('alloc:bulk:spec');
    expect(stateReasonOf({ kind: 'shipment', operation: 'split', shipmentId: 's1' })).toBe('alloc:shipment:split:s1');
  });

  it('칼럼 길이(128자)를 넘지 않는다', () => {
    const reason = stateReasonOf({ kind: 'shipment', operation: 'x'.repeat(200), shipmentId: 's1' });

    expect(reason.length).toBe(128);
    expect(reason.startsWith('alloc:shipment:')).toBe(true);
  });
});
