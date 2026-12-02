import { CustomError } from '@/lib/api/customError';
import {
  manualOrderConflictOf,
  singleConflictText,
  uploadConflictText,
  type ManualOrderConflict,
} from './order-conflict';

const conflict = (
  over: Partial<ManualOrderConflict> = {}
): ManualOrderConflict => ({
  orderNo: '1001',
  vendorName: '도매몰',
  round: 2,
  createdBy: 'u1',
  createdAt: '2026-12-02T01:10:00.000Z',
  ...over,
});
const names: Record<string, string> = { u1: '김담당', u2: '박담당' };
const nameOf = (id: string | null) => (id ? (names[id] ?? '') : '');
const NOW = new Date('2026-12-02T05:00:00.000Z');

describe('먼저 넣은 주문 읽기', () => {
  it('409 details 에서 꺼낸다', () => {
    const error = new CustomError({
      message: '이미 있습니다',
      statusCode: 409,
      response: { details: { manualOrderConflict: conflict() } },
    });

    expect(manualOrderConflictOf(error)).toEqual(conflict());
  });

  it('모양이 다르면 버린다', () => {
    const error = new CustomError({
      message: '이미 있습니다',
      statusCode: 409,
      response: { details: { manualOrderConflict: { orderNo: 1 } } },
    });

    expect(manualOrderConflictOf(error)).toBeNull();
  });
});

describe('겹침 모달 문구', () => {
  it('한 사람이 넣었으면 그 이름으로, 차수와 시각을 붙인다', () => {
    expect(
      uploadConflictText(
        [conflict(), conflict({ orderNo: '1002' })],
        { sent: 10, saved: 8 },
        nameOf,
        NOW
      )
    ).toEqual({
      body: '올린 10건 중 2건은 김담당님이 먼저 넣었어요.',
      details: ['도매몰 · 2차 · 10:10'],
      guide:
        '겹치지 않은 8건만 저장했어요. 같은 파일을 두 번 올리지 않았는지 확인해 주세요.',
    });
  });

  it('여러 사람이거나 누군지 모르면 다른 사람이', () => {
    expect(
      uploadConflictText(
        [conflict(), conflict({ createdBy: 'u2' })],
        { sent: 2, saved: 0 },
        nameOf,
        NOW
      ).body
    ).toBe('올린 2건 중 2건은 다른 사람이 먼저 넣었어요.');
    expect(
      uploadConflictText([null], { sent: 1, saved: 0 }, nameOf, NOW)
    ).toMatchObject({
      body: '올린 1건 중 1건은 다른 사람이 먼저 넣었어요.',
      details: [],
    });
  });

  it('개별 입력은 한 건 문구로', () => {
    expect(
      singleConflictText(
        conflict({ vendorName: null, round: null, createdBy: null }),
        nameOf,
        NOW
      )
    ).toEqual({
      body: '이 주문은 다른 사람이 먼저 넣었어요.',
      details: ['수기·기타 · 10:10'],
      guide:
        '이 주문은 저장하지 않았어요. 같은 주문을 두 번 넣지 않았는지 확인해 주세요.',
    });
  });

  it('오늘이 아닌 차수는 날짜까지 적어 구분한다', () => {
    expect(
      uploadConflictText(
        [conflict(), conflict({ createdAt: '2026-12-01T01:10:00.000Z' })],
        { sent: 2, saved: 0 },
        nameOf,
        NOW
      ).details
    ).toEqual(['도매몰 · 2차 · 10:10', '도매몰 · 2차 · 12-01 10:10']);
  });
});
