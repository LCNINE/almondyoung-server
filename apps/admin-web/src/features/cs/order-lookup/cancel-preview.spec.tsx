/** @jest-environment jsdom */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { client } from '@/lib/api/client';
import { CancelPreview } from './cancel-preview';

jest.mock('@/lib/api/client', () => ({ client: { post: jest.fn() } }));

const post = client.post as jest.Mock;
const orderId = '11111111-1111-4111-8111-111111111111';
const lineId = '22222222-2222-4222-8222-222222222222';

beforeEach(() => post.mockReset());

it('선택 상품만 Core 취소 미리보기에 보내고 적용 요청은 만들지 않는다', async () => {
  post.mockResolvedValue({
    data: {
      kind: 'cancel',
      allowed: true,
      refusal: null,
      effects: [{ text: '취소될 수량 1개', tone: 'loss' }],
      token: 'server-token',
    },
  });

  render(
    <CancelPreview
      orderId={orderId}
      lines={[{ id: lineId, productName: '상품 A', quantity: 2 }]}
      targetLineId={lineId}
    />
  );

  fireEvent.click(screen.getByRole('button', { name: '영향 미리보기' }));

  await waitFor(() =>
    expect(screen.getByText('Core 미리보기: 현재 조건에서 가능')).toBeTruthy()
  );
  expect(post).toHaveBeenCalledTimes(1);
  expect(post).toHaveBeenCalledWith(
    expect.stringMatching(/\/order-edits\/preview$/),
    {
      salesOrderId: orderId,
      edit: {
        kind: 'cancel',
        cancelReason: 'CUSTOMER_REQUEST',
        lines: [{ salesOrderLineId: lineId, quantity: 1 }],
      },
    },
    { timeout: 10_000 }
  );
  expect(
    screen
      .getByRole('button', { name: '취소 적용 준비 중' })
      .hasAttribute('disabled')
  ).toBe(true);

  fireEvent.change(screen.getByLabelText('수량'), { target: { value: '2' } });
  expect(screen.queryByText('Core 미리보기: 현재 조건에서 가능')).toBeNull();
});
