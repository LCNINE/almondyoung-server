import type { CsRecord } from '@/lib/api/domains/orders/order-work-view.client';
import { csActorText, csLinesOf } from './cs-lines';
import type { WorkRow } from './work-rows';

const record = (over: Partial<CsRecord>): CsRecord => ({
  key: 'k',
  type: 'consult',
  done: true,
  salesOrderLineId: null,
  shipmentIds: null,
  at: '2026-12-01T00:00:00Z',
  actorId: null,
  ...over,
});

const row = (csRecords: CsRecord[], over: Partial<WorkRow> = {}) =>
  ({
    lineId: 'a',
    isFirstOfOrder: true,
    repeated: false,
    orderStatus: 'confirmed',
    warehouseCancelPendingQty: 0,
    cancelRequest: null,
    work: { csRecords },
    ...over,
  }) as WorkRow;

const texts = (r: WorkRow, bank = false, first = r) =>
  csLinesOf(r, first, bank).map((l) => l.text);

describe('C/S상태 줄', () => {
  it('기록이 없으면 비어 있다', () => {
    expect(texts(row([]))).toEqual([]);
  });

  it('주문 기록은 모든 줄에, 줄 기록은 그 줄에만 보인다', () => {
    const records = [
      record({ key: '1' }),
      record({ key: '2', type: 'soldout', salesOrderLineId: 'b' }),
      record({ key: '3', type: 'address', salesOrderLineId: 'a' }),
      record({ key: '4', type: 'address', salesOrderLineId: 'b' }),
      record({ key: '5', type: 'return', done: false, salesOrderLineId: 'a' }),
    ];

    expect(texts(row(records))).toEqual([
      '-01.일반상담처리완료',
      '-배송지수정처리완료',
      '-06.발송후반품미처리',
    ]);
  });

  it('환불은 그 환불이 걸린 줄에만 보이고, 걸린 줄을 모르면 첫 줄에 보인다', () => {
    const refund = { refundStatus: 'manual_pending' };
    const first = row([], { ...refund, refundLineIds: ['b'] });

    expect(texts(first)).toEqual([]);
    expect(
      texts(row([], { lineId: 'b', isFirstOfOrder: false }), false, first)
    ).toEqual(['-환불미처리']);
    expect(texts(row([], refund))).toEqual(['-환불미처리']);
    expect(texts(row([], { ...refund, isFirstOfOrder: false }))).toEqual([]);
  });

  it('취소 기록이 없는 취소 주문도 취소로 보이고, 환불 계좌가 필요하면 알린다', () => {
    expect(texts(row([], { orderStatus: 'cancelled' }), true)).toEqual([
      '-05.발송전취소처리완료',
      '-환불계좌미처리',
    ]);
  });

  it('역할로 남은 처리자는 역할 이름으로 보인다', () => {
    const name = (id: string | null | undefined) => (id === 'u1' ? '직원' : '');

    expect(csActorText('admin', name)).toBe('관리자');
    expect(csActorText('u1', name)).toBe('직원');
    expect(csActorText(null, name)).toBe('');
  });

  it('메모는 주문의 첫 줄에 내용까지 보인다', () => {
    const memo = '\n입고 후 발송\n둘째 줄';

    expect(texts(row([], { memo }))).toEqual(['-메모 : 입고 후 발송']);
    expect(texts(row([], { memo, isFirstOfOrder: false }))).toEqual([]);
  });

  it('상자가 정해진 기록은 그 상자의 줄에만 보이고, 상자가 없는 줄에는 남는다', () => {
    const records = [record({ type: 'address', shipmentIds: ['s1'] })];
    const box = (shipmentId: string) =>
      ({ box: { shipmentId } }) as Partial<WorkRow>;

    expect(texts(row(records, box('s1')))).toEqual(['-배송지수정처리완료']);
    expect(texts(row(records, box('s2')))).toEqual([]);
    expect(texts(row(records, { box: null }))).toEqual(['-배송지수정처리완료']);
  });

  it('송장변경은 한 줄로 보이고, 바뀐 번호는 마우스를 올렸을 때 보인다', () => {
    const records = [
      record({ type: 'waybill_change', note: '4123 → 5678 (합포장)' }),
    ];
    const [line] = csLinesOf(row(records), row(records), false);

    expect(line.text).toBe('-송장변경처리완료');
    expect(line.note).toBe('4123 → 5678 (합포장)');
  });
});
