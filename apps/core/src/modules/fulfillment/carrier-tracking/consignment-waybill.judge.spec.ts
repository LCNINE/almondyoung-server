import {
  judgeConsignmentWaybills,
  labelOrderNosOf,
  numberOf,
  shipmentSummaryOf,
  type ConsignmentDispatchFacts,
} from './consignment-waybill.judge';

const fact = (over: Partial<ConsignmentDispatchFacts> = {}): ConsignmentDispatchFacts => ({
  dispatchAttemptId: 'a1',
  attemptNo: 1,
  attemptStatus: 'dispatched',
  shipmentId: 's1',
  shipmentStatus: 'shipped',
  carrier: 'HANJIN',
  trackingNo: 'T1',
  waybillStatus: 'used',
  dispatchedAt: new Date('2026-01-01T00:00:00Z'),
  carrierAcceptedAt: null,
  carrierAnsweredAt: null,
  check: null,
  orders: [{ ownerId: 'h', fulfillmentMode: '3pl', labelOrderNo: null }],
  ...over,
});

describe('위탁 화주 출고 송장 판정', () => {
  it('출고가 살아 있고 송장이 used 일 때만 지금 번호다', () => {
    expect(numberOf({ attemptStatus: 'dispatched', waybillStatus: 'used' })).toEqual({ state: 'current' });
    expect(numberOf({ attemptStatus: 'recalled', waybillStatus: 'used' })).toEqual({
      state: 'old',
      reason: 'recalled',
    });
    expect(numberOf({ attemptStatus: 'dispatched', waybillStatus: 'voided' })).toEqual({
      state: 'old',
      reason: 'waybill_not_used',
    });
  });

  it('상자의 라벨 주문번호를 겹치지 않게 모으고, 번호 없는 주문은 빼며 라벨과 같은 순서를 지킨다', () => {
    expect(
      labelOrderNosOf([
        { ownerId: 'h', fulfillmentMode: '3pl', labelOrderNo: 'B-2' },
        { ownerId: 'h', fulfillmentMode: '3pl', labelOrderNo: null },
        { ownerId: 'h', fulfillmentMode: '3pl', labelOrderNo: 'A-1' },
        { ownerId: 'h', fulfillmentMode: '3pl', labelOrderNo: 'B-2' },
      ]),
    ).toEqual(['B-2', 'A-1']);
    const out = judgeConsignmentWaybills('h', [
      fact({ orders: [{ ownerId: 'h', fulfillmentMode: '3pl', labelOrderNo: 'A-1' }] }),
    ]);
    expect(out.shipments[0].orderNos).toEqual(['A-1']);
    expect(judgeConsignmentWaybills('h', [fact()]).shipments[0].orderNos).toEqual([]);
  });

  it('택배사가 마지막으로 답한 시각을 그대로 실어, 접수 미확인이 «아직 답 없음»인지 가르게 한다', () => {
    const at = new Date('2026-01-02T00:00:00Z');
    expect(judgeConsignmentWaybills('h', [fact()]).rows[0]).toMatchObject({
      pickup: 'unknown',
      carrierAnsweredAt: null,
    });
    expect(judgeConsignmentWaybills('h', [fact({ carrierAnsweredAt: at })]).rows[0]).toMatchObject({
      pickup: 'unknown',
      carrierAnsweredAt: at,
    });
  });

  it('택배사 이름을 코드표에서 싣는다', () => {
    expect(judgeConsignmentWaybills('h', [fact()]).rows[0]).toMatchObject({
      carrier: 'HANJIN',
      carrierName: '한진택배',
    });
  });

  describe('상자 판정', () => {
    const cur = (id: string) => ({ dispatchAttemptId: id, number: { state: 'current' as const } });
    const old = (id: string) => ({
      dispatchAttemptId: id,
      number: { state: 'old' as const, reason: 'recalled' as const },
    });

    it('현재 번호 하나뿐이면 그 번호를 알리고 주의는 없다', () => {
      expect(shipmentSummaryOf('s', ['A'], [cur('a1')])).toEqual({
        shipmentId: 's',
        orderNos: ['A'],
        handoverDispatchAttemptId: 'a1',
        attention: null,
      });
    });

    it('옛 번호가 있고 현재 번호가 하나면 새 번호를 알리고 정정 필요로 둔다', () => {
      expect(shipmentSummaryOf('s', [], [old('a1'), cur('a2')])).toMatchObject({
        handoverDispatchAttemptId: 'a2',
        attention: 'number_changed',
      });
    });

    it('현재 번호가 없거나 둘 이상이면 알릴 번호를 정하지 않는다', () => {
      expect(shipmentSummaryOf('s', [], [old('a1')])).toMatchObject({
        handoverDispatchAttemptId: null,
        attention: 'no_current_number',
      });
      expect(shipmentSummaryOf('s', [], [cur('a1'), cur('a2')])).toMatchObject({
        handoverDispatchAttemptId: null,
        attention: 'multiple_current_numbers',
      });
    });

    it('상자마다 한 줄을 페이지 순서로 싣고, 섞인 상자는 싣지 않는다', () => {
      const out = judgeConsignmentWaybills('h', [
        fact({ dispatchAttemptId: 'a1', shipmentId: 's2', attemptStatus: 'recalled' }),
        fact({ dispatchAttemptId: 'a2', shipmentId: 's2', attemptNo: 2 }),
        fact({ dispatchAttemptId: 'a3', shipmentId: 's1' }),
        fact({ dispatchAttemptId: 'a4', shipmentId: 's3', orders: [] }),
      ]);
      expect(out.shipments.map((x) => [x.shipmentId, x.handoverDispatchAttemptId, x.attention])).toEqual([
        ['s2', 'a2', 'number_changed'],
        ['s1', 'a3', null],
      ]);
      expect(out.mixed.map((m) => m.shipmentId)).toEqual(['s3']);
    });
  });

  it('집하 스캔이 있어야 받았다고 하고, 없으면 모름이다', () => {
    const at = new Date();
    expect(judgeConsignmentWaybills('h', [fact()]).rows[0].pickup).toBe('unknown');
    expect(judgeConsignmentWaybills('h', [fact({ carrierAcceptedAt: at })]).rows[0].pickup).toBe('scanned');
    expect(judgeConsignmentWaybills('h', [fact({ check: { acceptedScanAt: at } })]).rows[0].pickup).toBe('scanned');
  });

  it('같은 화주라도 3pl 이 아닌 출고주문이 들면 판정하지 않고 모드 섞임으로 드러낸다', () => {
    const out = judgeConsignmentWaybills('h', [
      fact({
        orders: [
          { ownerId: 'h', fulfillmentMode: '3pl', labelOrderNo: null },
          { ownerId: 'h', fulfillmentMode: 'in_house', labelOrderNo: null },
        ],
      }),
      fact({
        dispatchAttemptId: 'a2',
        shipmentId: 's2',
        orders: [{ ownerId: 'h', fulfillmentMode: null, labelOrderNo: null }],
      }),
    ]);
    expect(out.rows).toEqual([]);
    expect(out.mixed).toEqual([
      { shipmentId: 's1', reason: 'mixed_mode' },
      { shipmentId: 's2', reason: 'mixed_mode' },
    ]);
  });

  it('화주가 섞였거나 이 화주가 아닌 상자는 줄로 싣지 않고 섞인 상자로 한 번만 드러낸다', () => {
    const out = judgeConsignmentWaybills('h', [
      fact({
        dispatchAttemptId: 'a4',
        shipmentId: 's3',
        orders: [
          { ownerId: 'h', fulfillmentMode: '3pl', labelOrderNo: null },
          { ownerId: 'other', fulfillmentMode: '3pl', labelOrderNo: null },
        ],
      }),
      fact({
        orders: [
          { ownerId: 'h', fulfillmentMode: '3pl', labelOrderNo: null },
          { ownerId: null, fulfillmentMode: 'in_house', labelOrderNo: null },
        ],
      }),
      fact({
        dispatchAttemptId: 'a2',
        attemptNo: 2,
        orders: [
          { ownerId: 'h', fulfillmentMode: '3pl', labelOrderNo: null },
          { ownerId: null, fulfillmentMode: 'in_house', labelOrderNo: null },
        ],
      }),
      fact({ dispatchAttemptId: 'a3', shipmentId: 's2', orders: [] }),
    ]);
    expect(out.rows).toEqual([]);
    expect(JSON.stringify(out)).not.toContain('other');
    expect(out.mixed).toEqual([
      { shipmentId: 's3', reason: 'mixed_holder' },
      { shipmentId: 's1', reason: 'mixed_holder' },
      { shipmentId: 's2', reason: 'mixed_holder' },
    ]);
  });
});
