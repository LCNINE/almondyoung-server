/** @jest-environment jsdom */
import { render, screen } from '@testing-library/react';
import { useReadGate } from '@/features/main/read-gate';
import { useOrderWorkView } from '@/lib/services/orders/order-work-view';
import { CsLineRecords } from './cs-line-records';

jest.mock('@/features/main/read-gate', () => ({ useReadGate: jest.fn() }));
jest.mock('@/lib/services/orders/order-work-view', () => ({
  useOrderWorkView: jest.fn(),
}));

it('이 줄의 더 보내기 사유만 보여 주고 다른 줄·자유 글·송장 번호는 숨긴다', () => {
  jest.mocked(useReadGate).mockReturnValue({
    enabled: true,
    pending: false,
    failed: false,
  } as ReturnType<typeof useReadGate>);
  jest.mocked(useOrderWorkView).mockReturnValue({
    works: new Map([
      [
        'order-a',
        {
          csRecords: [
            {
              key: 'extra-send:a:line-a',
              type: 'order_edit',
              salesOrderLineId: 'line-a',
              done: true,
              note: '누락 재발송 1개',
            },
            {
              key: 'extra-send:b:line-b',
              type: 'order_edit',
              salesOrderLineId: 'line-b',
              done: true,
              note: '샘플 더 보내기 2개',
            },
            {
              key: 'amendment:c:order_edit:line-a',
              type: 'order_edit',
              salesOrderLineId: 'line-a',
              done: true,
              note: 'HIDDEN_FREE_TEXT',
            },
            {
              key: 'waybill:d',
              type: 'waybill_change',
              salesOrderLineId: null,
              done: true,
              note: 'HIDDEN_TRACKING_NO',
            },
          ],
        },
      ],
    ]),
    ready: true,
    failed: false,
    refetch: jest.fn(),
  } as unknown as ReturnType<typeof useOrderWorkView>);

  render(
    <CsLineRecords
      orderId="order-a"
      lineId="line-a"
      lineName="상품"
      onClose={jest.fn()}
    />
  );

  expect(screen.getByText(/누락 재발송 1개/)).toBeTruthy();
  expect(document.body.textContent).not.toMatch(
    /샘플 더 보내기|HIDDEN_FREE_TEXT|HIDDEN_TRACKING_NO/
  );
});
