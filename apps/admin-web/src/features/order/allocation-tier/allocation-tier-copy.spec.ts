import type {
  AllocationTierLine,
  AllocationTierPreview,
} from '@/lib/types/dto/fulfillment';
import {
  TIER_LABEL,
  confirmButtonText,
  nothingToChangeText,
  previewRowsOf,
  stockGivenText,
  tierBadgeText,
  tierBlockedText,
  tierChangedText,
  tierDialogTitle,
  tierErrorText,
} from './allocation-tier-copy';

const line = (patch: Partial<AllocationTierLine> = {}): AllocationTierLine => ({
  orderNo: 'A-1023',
  skuName: '블랙 네일팁 M',
  fromQty: 2,
  toQty: 5,
  readyBefore: false,
  readyAfter: true,
  ...patch,
});

const preview = (
  patch: Partial<AllocationTierPreview> = {}
): AllocationTierPreview => ({
  tier: 'priority',
  from: 'normal',
  orderNos: ['A-1023'],
  token: 't',
  nothingToChange: false,
  gains: [],
  losses: [],
  unaffected: [],
  blocked: null,
  ...patch,
});

const sample = preview({
  gains: [line()],
  losses: [
    line({
      orderNo: 'B-0991',
      fromQty: 3,
      toQty: 0,
      readyBefore: true,
      readyAfter: false,
    }),
  ],
  unaffected: [{ orderNo: 'C-1002', reason: 'in_progress' }],
});

const httpError = (status: number, code?: string) => ({
  response: { status, data: { code, message: '서버 문구' } },
});

describe('allocation-tier-copy', () => {
  it('순위 이름과 배지: 보통은 표시하지 않는다', () => {
    expect(TIER_LABEL.hold).toBe('배정 보류');
    expect(tierBadgeText('normal')).toBeNull();
    expect(tierBadgeText('priority')).toBe('우선');
    expect(tierBadgeText('low')).toBe('후순위');
    expect(tierBadgeText('mixed')).toBe('순위 섞임');
  });

  it('창 제목과 확인 버튼', () => {
    expect(tierDialogTitle('A-1023', 'priority')).toBe(
      '주문 A-1023 을 «우선»으로'
    );
    expect(tierDialogTitle('B-1', 'low')).toBe('주문 B-1 을 «후순위»로');
    expect(tierDialogTitle(null, 'hold')).toBe('이 주문을 «배정 보류»로');
    expect(tierChangedText('low')).toBe('순위를 후순위로 바꿨습니다');
    expect(confirmButtonText('priority')).toBe('우선으로 바꾸기');
    expect(confirmButtonText('normal')).toBe('보통으로 바꾸기');
    expect(confirmButtonText('low')).toBe('후순위로 바꾸기');
    expect(confirmButtonText('hold')).toBe('배정 보류로 바꾸기');
  });

  it('미리보기 줄: 받는 줄·내주는 줄·영향 없음', () => {
    const rows = previewRowsOf(sample);
    expect(rows.gains[0]).toEqual({
      text: '블랙 네일팁 M',
      qtyText: '2개 → 5개',
      outcome: '이 주문이 나갈 수 있게 됩니다',
    });
    expect(rows.losses[0]).toEqual({
      text: '주문 B-0991 · 블랙 네일팁 M',
      qtyText: '3개 → 0개',
      outcome: '나갈 수 있음 → 못 나감',
    });
    expect(rows.unaffected).toEqual(['주문 C-1002 — 영향 없음 (작업 중)']);
    expect(rows.nothingMoves).toBe(false);
    expect(rows.nothingToChange).toBe(false);
  });

  it('보류·후순위로 내리면 재고를 받는 쪽은 다른 주문이다 — 받는 줄에 그 주문 번호를, 내주는 줄은 «이 주문» 으로', () => {
    const rows = previewRowsOf(
      preview({
        tier: 'hold',
        orderNos: ['A-1023'],
        gains: [
          line({
            orderNo: 'B-0991',
            fromQty: 0,
            toQty: 3,
            readyBefore: false,
            readyAfter: true,
          }),
        ],
        losses: [
          line({
            orderNo: 'A-1023',
            fromQty: 3,
            toQty: 0,
            readyBefore: true,
            readyAfter: false,
          }),
        ],
      })
    );
    expect(rows.gains[0]).toEqual({
      text: '주문 B-0991 · 블랙 네일팁 M',
      qtyText: '0개 → 3개',
      outcome: '나갈 수 있게 됩니다',
    });
    expect(rows.losses[0]).toEqual({
      text: '이 주문 · 블랙 네일팁 M',
      qtyText: '3개 → 0개',
      outcome: '나갈 수 있음 → 못 나감',
    });
  });

  it('결과 문구는 준비 상태가 바뀔 때만 붙는다', () => {
    const rows = previewRowsOf(
      preview({
        gains: [line({ readyBefore: true, readyAfter: true })],
        losses: [
          line({ readyBefore: false, readyAfter: false }),
          line({ readyBefore: true, readyAfter: true }),
        ],
      })
    );
    expect(rows.gains[0].outcome).toBeNull();
    expect(rows.losses[0].outcome).toBe('못 나감 그대로');
    expect(rows.losses[1].outcome).toBeNull();
  });

  it('영향 없음 사유별 문구', () => {
    const rows = previewRowsOf(
      preview({
        unaffected: [
          { orderNo: 'D-1', reason: 'no_draft_line' },
          { orderNo: 'D-2', reason: 'handed_over' },
        ],
      })
    );
    expect(rows.unaffected).toEqual([
      '주문 D-1 — 영향 없음 (대기 중인 상자 없음)',
      '주문 D-2 — 영향 없음 (셀메이트 출고)',
    ]);
  });

  it('옮길 재고가 없으면 nothingMoves, 바꿀 것이 없으면 nothingToChange', () => {
    expect(previewRowsOf(preview()).nothingMoves).toBe(true);
    const same = previewRowsOf(preview({ nothingToChange: true }));
    expect(same.nothingToChange).toBe(true);
    expect(nothingToChangeText('priority')).toBe('이미 «우선»입니다');
  });

  it('바꿀 수 없는 까닭', () => {
    expect(tierBlockedText(null)).toBeNull();
    expect(tierBlockedText('allocation_excluded')).toBe(
      '배정 제외를 해제한 뒤 순위를 바꿔 주세요'
    );
    expect(tierBlockedText('handed_over')).toBe(
      '셀메이트로 내보내는 주문은 순위를 바꿀 수 없습니다'
    );
    expect(tierBlockedText('supplier_box')).toBe(
      '입점사가 직접 보내는 주문은 순위를 바꿀 수 없습니다'
    );
  });

  it('서버 오류 문구', () => {
    expect(tierErrorText(httpError(409, 'ALLOCATION_TIER_PREVIEW_STALE'))).toBe(
      '그 사이 재고가 바뀌었습니다. 다시 확인해 주세요'
    );
    expect(tierErrorText(httpError(409, 'STOCK_ALLOCATION_BUSY'))).toBe(
      '잠시 뒤 다시 시도해 주세요'
    );
    expect(tierErrorText(httpError(409, 'DEADLOCK_RETRY'))).toBe(
      '잠시 뒤 다시 시도해 주세요'
    );
    expect(tierErrorText(httpError(409, 'ALLOCATION_TIER_BLOCKED'))).toBe(
      '셀메이트나 입점사가 보내는 주문은 순위를 바꿀 수 없습니다'
    );
    expect(tierErrorText(httpError(404))).toBe(
      '취소된 주문이라 순위를 바꿀 수 없습니다'
    );
    expect(tierErrorText(httpError(500))).toBe(
      '순위를 바꾸지 못했습니다. 새로고침한 뒤 다시 해 주세요'
    );
    expect(tierErrorText(new Error('x'))).toBe(
      '순위를 바꾸지 못했습니다. 새로고침한 뒤 다시 해 주세요'
    );
  });

  it('재고를 내준 기록', () => {
    const text = stockGivenText({
      at: '2026-11-29T03:00:00.000Z',
      orderNos: ['A-1', 'A-2', 'A-3', 'A-4'],
    });
    // 순위가 바뀐 것은 이 주문일 수도, 받은 주문일 수도 있다 — 누가 바꿨는지 말하지 않는다
    expect(text).toMatch(
      /12:00 순위 변경으로 #A-1, #A-2, #A-3 외 1건에 재고를 내줬습니다$/
    );
    expect(
      stockGivenText({ at: '2026-11-29T03:00:00.000Z', orderNos: [] })
    ).toContain('다른 주문');
  });
});
