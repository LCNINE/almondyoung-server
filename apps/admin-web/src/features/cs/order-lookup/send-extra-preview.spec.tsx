/** @jest-environment jsdom */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { client } from '@/lib/api/client';
import { CustomError } from '@/lib/api/customError';
import { SendExtraPreview } from './send-extra-preview';

jest.mock('@/lib/api/client', () => ({
  client: { post: jest.fn(), get: jest.fn() },
}));
jest.mock('@/features/order/input/add-window/product-picker', () => ({
  ProductPicker: ({ onPick }: { onPick: (items: unknown[]) => void }) => (
    <button
      type="button"
      onClick={() =>
        onPick([
          {
            variantId: '22222222-2222-4222-8222-222222222222',
            name: '샘플',
            optionText: '빨강',
          },
        ])
      }
    >
      샘플 고르기
    </button>
  ),
}));

// eslint-disable-next-line @typescript-eslint/unbound-method
const post = jest.mocked(client.post);
// eslint-disable-next-line @typescript-eslint/unbound-method
const get = jest.mocked(client.get);
const orderId = '11111111-1111-4111-8111-111111111111';
const lineId = '33333333-3333-4333-8333-333333333333';

function renderPreview() {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <SendExtraPreview
        orderId={orderId}
        lines={[{ id: lineId, productName: '원래 상품', quantity: 2 }]}
        closed={false}
      />
    </QueryClientProvider>
  );
}

beforeEach(() => {
  post.mockReset();
  get.mockReset();
  window.sessionStorage.clear();
  Object.defineProperty(window.crypto, 'randomUUID', {
    configurable: true,
    value: () => '44444444-4444-4444-8444-444444444444',
  });
});

it.each([
  { originalTotalAmount: 1000, expectedAmount: '불변' },
  { originalTotalAmount: null, expectedAmount: '확인 불가' },
])(
  '적용 후 해당 정정의 0원 줄·새 상자 예약·금액 $expectedAmount를 다시 읽는다',
  async ({ originalTotalAmount, expectedAmount }) => {
    const extraLineId = '55555555-5555-4555-8555-555555555555';
    const shipmentId = '66666666-6666-4666-8666-666666666666';
    post.mockResolvedValueOnce({
      data: {
        kind: 'send_extra',
        allowed: true,
        refusal: null,
        token: 'token',
        effects: [],
      },
    });
    post.mockResolvedValueOnce({
      data: {
        kind: 'send_extra',
        amendmentId: 'amendment-1',
        status: 'applied',
      },
    });
    get.mockImplementation((url) => {
      const path = String(url);
      if (path.endsWith('/amendments'))
        return {
          data: [
            {
              id: 'amendment-1',
              deltas: [
                {
                  type: 'extra_send',
                  shipmentId,
                  fulfillmentOrderId: 'fo-1',
                  lines: [{ salesOrderLineId: extraLineId }],
                },
              ],
            },
          ],
        } as never;
      if (path.endsWith('/fulfillments/fo-1/shipments'))
        return {
          data: [
            { id: shipmentId, status: 'draft', totalQty: 2, reservedQty: 1 },
          ],
        } as never;
      return {
        data: {
          totalAmount: 1000,
          lines: [
            { id: lineId, unitPrice: 1000, totalPrice: 1000 },
            { id: extraLineId, unitPrice: 0, totalPrice: 0 },
          ],
          fulfillmentOrder: { id: 'fo-1' },
        },
      } as never;
    });

    render(
      <QueryClientProvider client={new QueryClient()}>
        <SendExtraPreview
          orderId={orderId}
          lines={[{ id: lineId, productName: '원래 상품', quantity: 2 }]}
          closed={false}
          originalTotalAmount={originalTotalAmount}
        />
      </QueryClientProvider>
    );
    fireEvent.change(screen.getByLabelText('다시 보낼 주문 상품 줄'), {
      target: { value: lineId },
    });
    fireEvent.change(screen.getByLabelText('작업 사유'), {
      target: { value: '누락' },
    });
    fireEvent.click(screen.getByRole('button', { name: '영향 미리보기' }));
    await screen.findByRole('button', { name: '보낼 것 더하기 적용' });
    fireEvent.click(
      screen.getByRole('button', { name: '보낼 것 더하기 적용' })
    );

    await screen.findByText(
      new RegExp(
        `이번 정정의 0원 줄 1개 · 새 상자 draft · 예약 1/2개 · 주문 금액 ${expectedAmount}`
      )
    );
    expect(get).toHaveBeenCalledTimes(3);
  }
);

it('샘플을 고르는 동안 preview 0, 명시적 클릭 1회에 variantId를 보낸다', async () => {
  post.mockResolvedValue({
    data: {
      kind: 'send_extra',
      allowed: true,
      refusal: null,
      token: 'token',
      effects: [],
    },
  });

  renderPreview();
  fireEvent.change(screen.getByLabelText('보낼 사유'), {
    target: { value: 'sample' },
  });
  fireEvent.click(screen.getByRole('button', { name: '상품 고르기' }));
  fireEvent.click(screen.getByRole('button', { name: '샘플 고르기' }));
  expect(post).not.toHaveBeenCalled();

  fireEvent.click(screen.getByRole('button', { name: '영향 미리보기' }));
  await waitFor(() => expect(post).toHaveBeenCalledTimes(1));
  expect(post.mock.calls[0]?.[1]).toEqual({
    salesOrderId: orderId,
    edit: {
      kind: 'send_extra',
      reason: 'sample',
      lines: [
        { variantId: '22222222-2222-4222-8222-222222222222', quantity: 1 },
      ],
    },
  });
});

it('stale 거절 뒤 입력과 서버 사유·다음 단계를 보존한다', async () => {
  post.mockResolvedValueOnce({
    data: {
      kind: 'send_extra',
      allowed: true,
      refusal: null,
      token: 'token',
      effects: [],
    },
  });
  post.mockRejectedValueOnce(
    new CustomError({
      message: '상자가 바뀌었습니다',
      statusCode: 409,
      response: {
        code: 'ORDER_EDIT_PREVIEW_STALE',
        message: '상자가 바뀌었습니다',
      },
    })
  );

  renderPreview();
  fireEvent.change(screen.getByLabelText('다시 보낼 주문 상품 줄'), {
    target: { value: lineId },
  });
  fireEvent.change(screen.getByLabelText('작업 사유'), {
    target: { value: '고객 요청' },
  });
  fireEvent.click(screen.getByRole('button', { name: '영향 미리보기' }));
  await screen.findByRole('button', { name: '보낼 것 더하기 적용' });
  fireEvent.click(screen.getByRole('button', { name: '보낼 것 더하기 적용' }));

  await screen.findByText(/상자가 바뀌었습니다/);
  expect(screen.getByRole('alert').textContent).toContain('다음:');
  expect(screen.getByLabelText<HTMLInputElement>('작업 사유').value).toBe(
    '고객 요청'
  );
  expect(window.sessionStorage.length).toBe(0);
});

it.each([
  [
    'SEND_EXTRA_RESEND_LIMIT',
    '남은 수량(1개)보다 많이 다시 보낼 수 없습니다',
    '다음: 수량을 남은 수량 이하로 줄이고 다시 미리보기 하세요.',
  ],
  [
    'SEND_EXTRA_SOURCE_CANCELLED',
    '남은 수량(0개)보다 많이 다시 보낼 수 없습니다',
    '다음: 이 줄은 남은 수량이 없습니다. 다른 주문 상품 줄을 고르세요.',
  ],
  [
    'ORDER_EDIT_BLOCKED',
    '상품매칭이 없는 상품은 보낼 수 없습니다',
    '다음: 상품매칭·출고주문·재고와 상자 상태를 확인하고 출고 담당자에게 넘기세요.',
  ],
])('%s 거절의 다음 행동을 안내한다', async (code, message, nextStep) => {
  post.mockResolvedValueOnce({
    data: {
      kind: 'send_extra',
      allowed: false,
      refusal: {
        code,
        message,
      },
      token: null,
      effects: [],
    },
  });

  renderPreview();
  fireEvent.change(screen.getByLabelText('다시 보낼 주문 상품 줄'), {
    target: { value: lineId },
  });
  fireEvent.change(screen.getByLabelText('작업 사유'), {
    target: { value: '고객 요청' },
  });
  fireEvent.click(screen.getByRole('button', { name: '영향 미리보기' }));

  await screen.findByText(message);
  expect(screen.getByText(nextStep)).toBeTruthy();
});

it('응답 유실 뒤 새 키를 잠그고 같은 키 결과만 조회한다', async () => {
  post.mockResolvedValueOnce({
    data: {
      kind: 'send_extra',
      allowed: true,
      refusal: null,
      token: 'token',
      effects: [],
    },
  });
  post.mockRejectedValueOnce(new Error('network'));
  post.mockResolvedValueOnce({ data: { state: 'unknown', amendmentId: null } });

  renderPreview();
  fireEvent.change(screen.getByLabelText('다시 보낼 주문 상품 줄'), {
    target: { value: lineId },
  });
  fireEvent.change(screen.getByLabelText('작업 사유'), {
    target: { value: '고객 요청' },
  });
  fireEvent.click(screen.getByRole('button', { name: '영향 미리보기' }));
  await screen.findByRole('button', { name: '보낼 것 더하기 적용' });
  fireEvent.click(screen.getByRole('button', { name: '보낼 것 더하기 적용' }));

  await screen.findByRole('button', { name: '같은 작업 결과 확인' });
  expect(
    screen.queryByRole('button', { name: '보낼 것 더하기 적용' })
  ).toBeNull();
  expect(
    screen
      .getByRole('button', { name: '영향 미리보기' })
      .hasAttribute('disabled')
  ).toBe(true);
  expect(
    JSON.parse(
      window.sessionStorage.getItem(`cs-send-extra-outcome:${orderId}`) ?? '{}'
    )
  ).toMatchObject({ orderId, kind: 'send_extra' });

  fireEvent.click(screen.getByRole('button', { name: '같은 작업 결과 확인' }));
  await waitFor(() => expect(post).toHaveBeenCalledTimes(3));
  expect(post.mock.calls[2]?.[1]).toEqual({
    salesOrderId: orderId,
    kind: 'send_extra',
  });
});

it('다시 보낼 줄과 고른 줄에 옵션을 함께 보여 준다', () => {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <SendExtraPreview
        orderId={orderId}
        lines={[
          {
            id: lineId,
            productName: '브러시',
            optionText: '빨강',
            quantity: 2,
          },
        ]}
        closed={false}
      />
    </QueryClientProvider>
  );

  expect(
    screen.getByRole('option', { name: '브러시 · 빨강 · 주문 2개' })
  ).not.toBeNull();
  fireEvent.change(screen.getByLabelText('다시 보낼 주문 상품 줄'), {
    target: { value: lineId },
  });
  expect(screen.getByText('브러시 · 빨강')).not.toBeNull();
});

it('옵션을 읽는 중에 고른 줄도 다 읽으면 옵션 이름으로 바뀐다', () => {
  const client = new QueryClient();
  const view = (optionText: string) => (
    <QueryClientProvider client={client}>
      <SendExtraPreview
        orderId={orderId}
        lines={[{ id: lineId, productName: '브러시', optionText, quantity: 2 }]}
        closed={false}
      />
    </QueryClientProvider>
  );
  const { rerender } = render(view('옵션 확인 중'));
  fireEvent.change(screen.getByLabelText('다시 보낼 주문 상품 줄'), {
    target: { value: lineId },
  });
  expect(screen.getByText('브러시 · 옵션 확인 중')).not.toBeNull();

  rerender(view('빨강'));

  expect(screen.getByText('브러시 · 빨강')).not.toBeNull();
  expect(screen.queryByText('브러시 · 옵션 확인 중')).toBeNull();
});
