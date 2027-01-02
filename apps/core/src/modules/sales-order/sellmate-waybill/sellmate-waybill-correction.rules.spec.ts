import {
  correctionRequestHash,
  judgeSellmateWaybillCorrection,
  type SellmateWaybillCorrectionFacts,
} from './sellmate-waybill-correction.rules';

const facts = (overrides: Partial<SellmateWaybillCorrectionFacts> = {}): SellmateWaybillCorrectionFacts => ({
  target: { salesOrderId: 'so-1', carrier: 'HANJIN', trackingNo: '537995363920', voided: false },
  sameTrackingRows: [],
  trackingInWms: false,
  resultOrder: { id: 'so-1', status: 'shipped', hasActiveWmsWaybill: false },
  ...overrides,
});

const voidedTarget = { salesOrderId: 'so-1', carrier: 'HANJIN' as const, trackingNo: '537995363920', voided: true };

describe('judgeSellmateWaybillCorrection', () => {
  describe('무효', () => {
    it('살아 있는 송장은 무효로 만든다', () => {
      expect(judgeSellmateWaybillCorrection({ kind: 'void', trackingNo: null, carrier: null }, facts())).toBeNull();
    });

    it('이미 무효면 거절한다', () => {
      expect(
        judgeSellmateWaybillCorrection({ kind: 'void', trackingNo: null, carrier: null }, facts({ target: voidedTarget })),
      ).toBe('SELLMATE_WAYBILL_ALREADY_VOIDED');
    });
  });

  describe('복구', () => {
    it('무효인 송장만 되살린다', () => {
      expect(judgeSellmateWaybillCorrection({ kind: 'restore', trackingNo: null, carrier: null }, facts())).toBe(
        'SELLMATE_WAYBILL_NOT_VOIDED',
      );
      expect(
        judgeSellmateWaybillCorrection({ kind: 'restore', trackingNo: null, carrier: null }, facts({ target: voidedTarget })),
      ).toBeNull();
    });

    it('합포장 — 같은 번호가 다른 주문에 살아 있어도 되살린다', () => {
      expect(
        judgeSellmateWaybillCorrection(
          { kind: 'restore', trackingNo: null, carrier: null },
          facts({ target: voidedTarget, sameTrackingRows: [{ salesOrderId: 'so-2', voided: false }] }),
        ),
      ).toBeNull();
    });

    it('무효인 동안 같은 번호가 WMS 송장으로 나갔으면 거절한다', () => {
      expect(
        judgeSellmateWaybillCorrection(
          { kind: 'restore', trackingNo: null, carrier: null },
          facts({ target: voidedTarget, trackingInWms: true }),
        ),
      ).toBe('SELLMATE_WAYBILL_TRACKING_IN_WMS');
    });

    it('WMS 송장이 붙은 주문에는 되살리지 않는다', () => {
      expect(
        judgeSellmateWaybillCorrection(
          { kind: 'restore', trackingNo: null, carrier: null },
          facts({ target: voidedTarget, resultOrder: { id: 'so-1', status: 'shipped', hasActiveWmsWaybill: true } }),
        ),
      ).toBe('SELLMATE_WAYBILL_ORDER_HAS_WMS_WAYBILL');
    });
  });

  describe('교체', () => {
    const replace = (trackingNo: string, carrier: 'HANJIN' | 'LOGEN' = 'HANJIN') =>
      ({ kind: 'replace', trackingNo, carrier }) as const;

    it('새 번호로 바꾼다', () => {
      expect(judgeSellmateWaybillCorrection(replace('537995363999'), facts())).toBeNull();
    });

    it('택배사만 잘못 적힌 것도 교체다', () => {
      expect(judgeSellmateWaybillCorrection(replace('537995363920', 'LOGEN'), facts())).toBeNull();
    });

    it('번호·택배사가 그대로면 거절한다', () => {
      expect(judgeSellmateWaybillCorrection(replace('537995363920'), facts())).toBe(
        'SELLMATE_WAYBILL_TRACKING_UNCHANGED',
      );
    });

    it('이 주문에 이미 있는 번호·이 주문에서 무효가 된 번호·WMS 번호는 쓰지 않는다', () => {
      expect(
        judgeSellmateWaybillCorrection(
          replace('537995363999'),
          facts({ sameTrackingRows: [{ salesOrderId: 'so-1', voided: false }] }),
        ),
      ).toBe('SELLMATE_WAYBILL_TRACKING_TAKEN');
      expect(
        judgeSellmateWaybillCorrection(
          replace('537995363999'),
          facts({ sameTrackingRows: [{ salesOrderId: 'so-1', voided: true }] }),
        ),
      ).toBe('SELLMATE_WAYBILL_TRACKING_VOIDED');
      expect(judgeSellmateWaybillCorrection(replace('537995363999'), facts({ trackingInWms: true }))).toBe(
        'SELLMATE_WAYBILL_TRACKING_IN_WMS',
      );
    });

    it('합포장 — 다른 주문에 붙은 번호(무효 포함)로도 바꾼다', () => {
      expect(
        judgeSellmateWaybillCorrection(
          replace('537995363999'),
          facts({
            sameTrackingRows: [
              { salesOrderId: 'so-2', voided: false },
              { salesOrderId: 'so-3', voided: true },
            ],
          }),
        ),
      ).toBeNull();
    });

    it('무효인 송장은 교체하지 않는다', () => {
      expect(judgeSellmateWaybillCorrection(replace('537995363999'), facts({ target: voidedTarget }))).toBe(
        'SELLMATE_WAYBILL_ALREADY_VOIDED',
      );
    });
  });

  describe('옮기기', () => {
    const reassign = { kind: 'reassign', trackingNo: null, carrier: null } as const;
    const to = (status: string, hasActiveWmsWaybill = false) => ({ id: 'so-2', status, hasActiveWmsWaybill });

    it('다른 주문으로 옮긴다', () => {
      expect(judgeSellmateWaybillCorrection(reassign, facts({ resultOrder: to('shipped') }))).toBeNull();
    });

    it('같은 주문·취소 주문·WMS 송장이 붙은 주문으로는 옮기지 않는다', () => {
      expect(judgeSellmateWaybillCorrection(reassign, facts())).toBe('SELLMATE_WAYBILL_SAME_ORDER');
      expect(judgeSellmateWaybillCorrection(reassign, facts({ resultOrder: to('cancelled') }))).toBe(
        'SELLMATE_WAYBILL_ORDER_CANCELLED',
      );
      expect(judgeSellmateWaybillCorrection(reassign, facts({ resultOrder: to('shipped', true) }))).toBe(
        'SELLMATE_WAYBILL_ORDER_HAS_WMS_WAYBILL',
      );
    });

    it('받을 주문에 같은 번호가 이미 있으면 옮기지 않는다', () => {
      expect(
        judgeSellmateWaybillCorrection(
          reassign,
          facts({ resultOrder: to('shipped'), sameTrackingRows: [{ salesOrderId: 'so-2', voided: false }] }),
        ),
      ).toBe('SELLMATE_WAYBILL_TRACKING_TAKEN');
      expect(
        judgeSellmateWaybillCorrection(
          reassign,
          facts({ resultOrder: to('shipped'), sameTrackingRows: [{ salesOrderId: 'so-2', voided: true }] }),
        ),
      ).toBe('SELLMATE_WAYBILL_TRACKING_VOIDED');
    });

    it('합포장 — 같은 번호가 다른 주문에 있어도 옮긴다', () => {
      expect(
        judgeSellmateWaybillCorrection(
          reassign,
          facts({ resultOrder: to('shipped'), sameTrackingRows: [{ salesOrderId: 'so-3', voided: false }] }),
        ),
      ).toBeNull();
    });
  });
});

describe('correctionRequestHash', () => {
  const base = {
    kind: 'replace' as const,
    waybillId: 'w-1',
    trackingNo: '537995363999',
    carrier: 'HANJIN' as const,
    orderNo: null,
    reason: '오타',
  };

  it('같은 요청이면 같고, 바뀐 값이 있으면 다르다', () => {
    expect(correctionRequestHash(base)).toBe(correctionRequestHash({ ...base }));
    expect(correctionRequestHash(base)).not.toBe(correctionRequestHash({ ...base, trackingNo: '537995363998' }));
    expect(correctionRequestHash(base)).not.toBe(correctionRequestHash({ ...base, reason: '다른 주문 번호' }));
  });
});
