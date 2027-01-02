/** @jest-environment jsdom */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { client } from '@/lib/api/client';
import { CustomError } from '@/lib/api/customError';
import { LineCompositionPreview } from './line-composition-preview';

jest.mock('@/lib/api/client', () => ({ client: { post: jest.fn() } }));
jest.mock(
  '@/features/order/line-composition/components/sku-composition-picker',
  () => ({
    SkuSearchPanel: ({
      onAdd,
    }: {
      onAdd: (sku: { id: string; name: string }) => void;
    }) => (
      <button
        type="button"
        onClick={() =>
          onAdd({
            id: '22222222-2222-4222-8222-222222222222',
            name: '대체 SKU',
          })
        }
      >
        대체 SKU 선택
      </button>
    ),
    PickedSkuList: ({ value }: { value: Array<{ skuName: string }> }) => (
      <p>{value.map((sku) => sku.skuName).join(', ')}</p>
    ),
  })
);

// Jest replaces the transport method; this reference never uses a receiver.
// eslint-disable-next-line @typescript-eslint/unbound-method
const post = jest.mocked(client.post);
const orderId = '11111111-1111-4111-8111-111111111111';
const lineId = '33333333-3333-4333-8333-333333333333';
const key = '44444444-4444-4444-8444-444444444444';

function renderPreview() {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <LineCompositionPreview
        orderId={orderId}
        lines={[{ id: lineId, productName: '원래 상품', quantity: 1 }]}
        closed={false}
      />
    </QueryClientProvider>
  );
}

beforeEach(() => {
  post.mockReset();
  window.sessionStorage.clear();
  Object.defineProperty(window.crypto, 'randomUUID', {
    configurable: true,
    value: () => key,
  });
});

it('줄과 SKU 선택 중에는 미리보기를 요청하지 않고 명시적 클릭 한 번에 요청한다', async () => {
  post.mockResolvedValue({
    data: {
      kind: 'line_composition',
      allowed: true,
      refusal: null,
      token: 'token',
      effects: [],
    },
  });

  renderPreview();

  expect(post).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: '대체 SKU 선택' }));
  expect(post).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: '영향 미리보기' }));

  await waitFor(() => expect(post).toHaveBeenCalledTimes(1));
  expect(post.mock.calls[0]?.[1]).toEqual({
    salesOrderId: orderId,
    edit: {
      kind: 'line_composition',
      salesOrderLineId: lineId,
      items: [{ skuId: '22222222-2222-4222-8222-222222222222', qtyPerUnit: 1 }],
    },
  });
});

it('주문 줄이 여러 개면 줄을 고르기 전에는 preview를 보내지 않는다', () => {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <LineCompositionPreview
        orderId={orderId}
        lines={[
          { id: lineId, productName: '첫 상품', quantity: 1 },
          {
            id: '55555555-5555-4555-8555-555555555555',
            productName: '둘째 상품',
            quantity: 1,
          },
        ]}
        closed={false}
      />
    </QueryClientProvider>
  );

  fireEvent.click(screen.getByRole('button', { name: '대체 SKU 선택' }));
  expect(
    screen
      .getByRole('button', { name: '영향 미리보기' })
      .hasAttribute('disabled')
  ).toBe(true);
  expect(post).not.toHaveBeenCalled();
});

it.each([
  ['ORDER_EDIT_PREVIEW_STALE', '상자가 바뀌었습니다'],
  ['ORDER_EDIT_BOX_NOT_DRAFT', '작성 중 상자가 아닙니다'],
  ['ORDER_EDIT_BOX_DISPATCHED', '이미 나간 상자입니다'],
])(
  '확정 거절 %s 뒤 입력과 서버 사유·다음 길을 보존한다',
  async (code, message) => {
    post
      .mockResolvedValueOnce({
        data: {
          kind: 'line_composition',
          allowed: true,
          refusal: null,
          token: 'token',
          effects: [],
        },
      })
      .mockRejectedValueOnce(
        new CustomError({
          message,
          statusCode: 409,
          response: { code, message },
        })
      );

    renderPreview();
    fireEvent.click(screen.getByRole('button', { name: '대체 SKU 선택' }));
    fireEvent.change(screen.getByLabelText('작업 사유'), {
      target: { value: '고객 동의' },
    });
    fireEvent.click(screen.getByRole('button', { name: '영향 미리보기' }));
    await screen.findByRole('button', { name: '상품 구성 적용' });
    fireEvent.click(screen.getByRole('button', { name: '상품 구성 적용' }));

    await screen.findByText(new RegExp(message));
    expect(screen.getByRole('alert').textContent).toContain('다음:');
    if (code === 'ORDER_EDIT_BOX_DISPATCHED') {
      expect(screen.getByRole('alert').textContent).toContain(
        '반품·교환이 되는지 확인'
      );
      expect(screen.getByRole('alert').textContent).not.toContain(
        '작성 중으로 되돌'
      );
    }
    expect(screen.getByLabelText<HTMLInputElement>('작업 사유').value).toBe(
      '고객 동의'
    );
    expect(screen.getByText('대체 SKU')).toBeTruthy();
    expect(window.sessionStorage.length).toBe(0);
  }
);

it.each([
  ['shipped', '반품·교환이 되는지 확인'],
  ['failed', '상자 작업 기록을 확인'],
  ['recovery_required', '상자 작업 기록을 확인'],
])(
  '적용 단계의 %s 상자 거절에 맞는 다음 일을 안내한다',
  async (status, nextStep) => {
    post
      .mockResolvedValueOnce({
        data: {
          kind: 'line_composition',
          allowed: true,
          refusal: null,
          token: 'token',
          effects: [],
        },
      })
      .mockRejectedValueOnce(
        new CustomError({
          message: '상자를 바꿀 수 없습니다',
          statusCode: 409,
          response: {
            code: 'LINE_BOX_NOT_DRAFT',
            message: '상자를 바꿀 수 없습니다',
            details: {
              boxes: [
                {
                  shipmentId: 'box',
                  status,
                  batchId: null,
                  hasActiveWaybill: false,
                },
              ],
            },
          },
        })
      );

    renderPreview();
    fireEvent.click(screen.getByRole('button', { name: '대체 SKU 선택' }));
    fireEvent.change(screen.getByLabelText('작업 사유'), {
      target: { value: '고객 동의' },
    });
    fireEvent.click(screen.getByRole('button', { name: '영향 미리보기' }));
    await screen.findByRole('button', { name: '상품 구성 적용' });
    fireEvent.click(screen.getByRole('button', { name: '상품 구성 적용' }));

    await waitFor(() =>
      expect(screen.getByRole('alert').textContent).toContain(nextStep)
    );
    expect(screen.getByRole('alert').textContent).not.toContain(
      '작성 중으로 되돌'
    );
  }
);

it('응답을 못 받은 뒤 새 키 적용을 잠그고 같은 키 결과만 확인한다', async () => {
  post
    .mockResolvedValueOnce({
      data: {
        kind: 'line_composition',
        allowed: true,
        refusal: null,
        token: 'token',
        effects: [],
      },
    })
    .mockRejectedValueOnce(new Error('network'))
    .mockResolvedValueOnce({ data: { state: 'unknown', amendmentId: null } });

  renderPreview();
  fireEvent.click(screen.getByRole('button', { name: '대체 SKU 선택' }));
  fireEvent.change(screen.getByLabelText('작업 사유'), {
    target: { value: '고객 동의' },
  });
  fireEvent.click(screen.getByRole('button', { name: '영향 미리보기' }));
  await screen.findByRole('button', { name: '상품 구성 적용' });
  fireEvent.click(screen.getByRole('button', { name: '상품 구성 적용' }));

  await screen.findByRole('button', { name: '같은 작업 결과 확인' });
  expect(screen.queryByRole('button', { name: '상품 구성 적용' })).toBeNull();
  expect(
    screen
      .getByRole('button', { name: '영향 미리보기' })
      .hasAttribute('disabled')
  ).toBe(true);
  const stored: unknown = JSON.parse(
    window.sessionStorage.getItem(`cs-line-composition-outcome:${orderId}`) ??
      '{}'
  );
  expect(stored).toMatchObject({ orderId, key, kind: 'line_composition' });
  expect(typeof (stored as { at?: unknown }).at).toBe('number');

  fireEvent.click(screen.getByRole('button', { name: '같은 작업 결과 확인' }));
  await waitFor(() => expect(post).toHaveBeenCalledTimes(3));
  expect(post.mock.calls[2]?.[1]).toEqual({
    salesOrderId: orderId,
    kind: 'line_composition',
  });
});
