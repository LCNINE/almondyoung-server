import type {
  PurchaseOrderDiscrepancySummaryDto,
  PurchaseOrderInspectionDto,
} from '@/lib/types/dto/inventory';
import {
  lineDiscrepancyText,
  summaryCell,
  supplierMessage,
} from './discrepancy';

const summary = (
  extra: Partial<PurchaseOrderDiscrepancySummaryDto> = {}
): PurchaseOrderDiscrepancySummaryDto => ({
  inspectionCount: 1,
  discrepancyCount: 5,
  shortQty: 9,
  overQty: 3,
  unnotifiedCount: 1,
  lastInspectedAt: '2026-12-14T05:20:00.000Z',
  current: [],
  ...extra,
});

const inspection: PurchaseOrderInspectionDto = {
  id: 'i-1',
  inspectedAt: '2026-12-14T05:20:00.000Z',
  inspectedBy: 'u-1',
  supplierNotifiedAt: null,
  supplierNotifiedBy: null,
  discrepancies: [
    {
      skuId: 's1',
      skuName: '립 틴트 03 코랄',
      kind: 'short',
      reason: 'not_arrived',
      quantity: 3,
    },
    {
      skuId: 's1',
      skuName: '립 틴트 03 코랄',
      kind: 'short',
      reason: 'damaged',
      quantity: 1,
    },
    {
      skuId: 's2',
      skuName: '쿠션 21호',
      kind: 'short',
      reason: 'later',
      quantity: 5,
    },
    {
      skuId: 's3',
      skuName: '아이 프라이머',
      kind: 'over',
      reason: 'extra',
      quantity: 2,
    },
    {
      skuId: 's4',
      skuName: '브러시 세트',
      kind: 'over',
      reason: 'wrong_item',
      quantity: 1,
    },
  ],
};

describe('검수 차이 표시', () => {
  it('목록 칸: 미전달이 있으면 미전달, 모두 전달했으면 전달함, 아랫줄은 부족·초과 수량과 KST 날짜', () => {
    expect(summaryCell(summary())).toEqual({
      text: '차이 5건 · 미전달',
      sent: false,
      sub: '부족 9 · 초과 3 · 12/14',
    });
    expect(summaryCell(summary({ unnotifiedCount: 0, overQty: 0 }))).toEqual({
      text: '차이 5건 · 전달함',
      sent: true,
      sub: '부족 9 · 12/14',
    });
    expect(summaryCell(null)).toBeNull();
  });

  it('KST 자정을 넘긴 검수는 다음 날로 보인다', () => {
    expect(
      summaryCell(summary({ lastInspectedAt: '2026-12-14T15:30:00.000Z' }))?.sub
    ).toBe('부족 9 · 초과 3 · 12/15');
  });

  it('발주처 전달 문구: 품목마다 한 줄로 묶고 사유별로 말한다', () => {
    expect(
      supplierMessage('8f3c21a0-1111-2222-3333-444444444444', inspection)
    ).toBe(
      [
        '[발주 8f3c21a0] 12/14 입고 검수 결과',
        '- 립 틴트 03 코랄: 3개 덜 옴, 1개 파손',
        '- 쿠션 21호: 5개 아직 안 옴 (추후 도착 예정이면 날짜 알려 주세요)',
        '- 아이 프라이머: 2개 더 옴',
        '- 브러시 세트: 발주와 다른 상품 1개 왔어요 (회수 방법 알려 주세요)',
      ].join('\n')
    );
  });

  it('발주 라인 한 줄: 서버가 준 그 품목의 지금 차이로 그린다', () => {
    const current = [
      {
        skuId: 's1',
        kind: 'short' as const,
        reason: 'not_arrived' as const,
        quantity: 2,
      },
      {
        skuId: 's3',
        kind: 'over' as const,
        reason: 'extra' as const,
        quantity: 2,
      },
    ];

    expect(lineDiscrepancyText('s1', current)).toBe('덜 옴 2');
    expect(lineDiscrepancyText('s3', current)).toBe('더 옴 2 (발주 외 입고)');
    expect(lineDiscrepancyText('none', current)).toBeNull();
    expect(lineDiscrepancyText('s1', undefined)).toBeNull();
  });
});
