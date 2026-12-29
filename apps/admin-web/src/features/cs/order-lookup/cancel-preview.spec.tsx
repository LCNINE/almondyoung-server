/** @jest-environment jsdom */
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { client } from '@/lib/api/client';
import { CustomError } from '@/lib/api/customError';
import { CancelPreview } from './cancel-preview';

jest.mock('@/lib/api/client', () => ({ client: { post: jest.fn() } }));

const post = client.post as jest.Mock;
const orderId = '11111111-1111-4111-8111-111111111111';
const lineId = '22222222-2222-4222-8222-222222222222';
const key = '33333333-3333-4333-8333-333333333333';

function renderPreview(closed = false, paymentHref?: string) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });

  return render(
    <QueryClientProvider client={queryClient}>
      <CancelPreview
        orderId={orderId}
        lines={[{ id: lineId, productName: '상품 A', quantity: 2 }]}
        targetLineId={lineId}
        closed={closed}
        paymentHref={paymentHref}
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

it('이미 닫힌 주문은 상품을 고를 수 없고 새 미리보기를 보내지 않는다', () => {
  renderPreview(true);

  expect(screen.getByText(/이미 닫힌 주문입니다/)).toBeTruthy();
  expect(
    screen.getByRole('combobox', { name: '상품' }).querySelectorAll('option')
  ).toHaveLength(1);
  expect(
    screen
      .getByRole('button', { name: '영향 미리보기' })
      .hasAttribute('disabled')
  ).toBe(true);
  expect(post).not.toHaveBeenCalled();
});

it('Core 미리보기가 거절하면 서버 이유와 다음 길을 함께 보인다', async () => {
  post.mockResolvedValue({
    data: {
      kind: 'cancel',
      allowed: false,
      refusal: {
        code: 'ORDER_EDIT_ORDER_CLOSED',
        message: '주문이 닫혔습니다',
      },
      effects: [],
      token: null,
    },
  });

  renderPreview();
  fireEvent.click(screen.getByRole('button', { name: '영향 미리보기' }));

  expect(await screen.findByText('주문이 닫혔습니다')).toBeTruthy();
  expect(screen.getByText(/다음: 닫힌 주문입니다/)).toBeTruthy();
  expect(
    screen
      .getByRole('button', { name: '선택 상품 취소 적용' })
      .hasAttribute('disabled')
  ).toBe(true);
});

it.each([
  'ORDER_EDIT_ORDER_CLOSED',
  'ORDER_EDIT_TARGET_NOT_IN_ORDER',
  'ORDER_EDIT_BOX_NOT_DRAFT',
  'ORDER_EDIT_NOTHING_TO_CHANGE',
  'ORDER_EDIT_BOX_IN_WORK',
  'ORDER_EDIT_BLOCKED',
  'ORDER_EDIT_SELLMATE_SHIPPED',
  'ORDER_EDIT_NOT_PERMITTED',
])('Core 거절 코드 %s 에 기본 다음 길을 쓰지 않는다', async (code) => {
  post.mockResolvedValue({
    data: {
      kind: 'cancel',
      allowed: false,
      refusal: { code, message: '서버 거절 사유' },
      effects: [],
      token: null,
    },
  });

  renderPreview();
  fireEvent.click(screen.getByRole('button', { name: '영향 미리보기' }));

  expect(await screen.findByText('서버 거절 사유')).toBeTruthy();
  expect(screen.getByText(/^다음:/).textContent).not.toContain(
    '주문 상태와 작업 기록을 다시 확인한 뒤 주문 담당자에게 넘기세요'
  );
  expect(
    screen
      .getByRole('button', { name: '선택 상품 취소 적용' })
      .hasAttribute('disabled')
  ).toBe(true);
});

it.each([
  ['ORDER_EDIT_SELLMATE_SHIPPED', '/payments/intent-1', 1],
  ['ORDER_EDIT_SELLMATE_SHIPPED', undefined, 0],
  ['ORDER_EDIT_BLOCKED', '/payments/intent-1', 0],
])('거절 %s, 결제 경로 %s 이면 결제 상세 링크가 %i개다', async (code, href, count) => {
  post.mockResolvedValue({
    data: {
      kind: 'cancel',
      allowed: false,
      refusal: { code, message: '서버 거절 사유' },
      effects: [],
      token: null,
    },
  });

  renderPreview(false, href);
  fireEvent.click(screen.getByRole('button', { name: '영향 미리보기' }));

  await screen.findByText('서버 거절 사유');
  const links = screen.queryAllByRole('link', { name: '결제 상세 열기' });
  expect(links).toHaveLength(count);
  if (count) expect(links[0].getAttribute('href')).toBe(href);
});

it('선택 상품만 Core 취소 미리보기에 보내고 입력 변경 시 미리보기를 무효화한다', async () => {
  post.mockResolvedValue({
    data: {
      kind: 'cancel',
      allowed: true,
      refusal: null,
      effects: [{ text: '취소될 수량 1개', tone: 'loss' }],
      token: 'server-token',
    },
  });

  renderPreview();

  expect(post).not.toHaveBeenCalled();
  expect(screen.getByRole('option', { name: /주문 수량 2개/ })).toBeTruthy();
  expect(screen.queryByRole('option', { name: /최대 2개/ })).toBeNull();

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
      .getByRole('button', { name: '선택 상품 취소 적용' })
      .hasAttribute('disabled')
  ).toBe(true);

  fireEvent.change(screen.getByLabelText('수량'), { target: { value: '2' } });
  expect(screen.queryByText('Core 미리보기: 현재 조건에서 가능')).toBeNull();
});

it('적용 응답 유실 뒤 같은 키로 unknown과 applied를 조회하며 새 취소를 보내지 않는다', async () => {
  let outcomeReads = 0;

  post.mockImplementation((url: string) => {
    if (url.endsWith('/preview')) {
      return Promise.resolve({
        data: {
          kind: 'cancel',
          allowed: true,
          refusal: null,
          effects: [{ text: '취소될 수량 1개', tone: 'loss' }],
          token: 'server-token',
        },
      });
    }
    if (url.endsWith('/outcome')) {
      outcomeReads += 1;
      return Promise.resolve({
        data: {
          state: outcomeReads === 1 ? 'unknown' : 'applied',
          amendmentId: outcomeReads === 1 ? null : key,
        },
      });
    }
    return Promise.reject(new Error('response lost'));
  });

  renderPreview();
  expect(
    screen.getByText(/다른 탭·기기에서 같은 주문을 조작하면 중복 요청/)
  ).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: '영향 미리보기' }));
  await screen.findByText('Core 미리보기: 현재 조건에서 가능');
  fireEvent.change(screen.getByLabelText('작업 사유'), {
    target: { value: '고객 요청 확인' },
  });
  fireEvent.click(screen.getByRole('button', { name: '선택 상품 취소 적용' }));

  await screen.findByText(/적용 결과를 받지 못했습니다/);
  expect(
    window.sessionStorage.getItem(`cs-cancel-outcome:${orderId}`)
  ).toContain(key);
  fireEvent.click(screen.getByRole('button', { name: '같은 작업 결과 확인' }));
  await screen.findByText(/결과 모름: 미실행의 증거가 아닙니다/);
  fireEvent.click(screen.getByRole('button', { name: '같은 작업 결과 확인' }));
  await screen.findByText(/같은 작업 키의 상품 취소 편집 기록을 확인했습니다/);

  expect(
    window.sessionStorage.getItem(`cs-cancel-outcome:${orderId}`)
  ).toBeNull();
  expect(
    post.mock.calls.filter(([url]) => url.endsWith('/order-edits'))
  ).toHaveLength(1);
  expect(post.mock.calls.filter(([url]) => url.endsWith('/outcome'))).toEqual([
    [
      expect.any(String),
      { salesOrderId: orderId, kind: 'cancel' },
      { headers: { 'Idempotency-Key': key }, timeout: 10_000 },
    ],
    [
      expect.any(String),
      { salesOrderId: orderId, kind: 'cancel' },
      { headers: { 'Idempotency-Key': key }, timeout: 10_000 },
    ],
  ]);
});

it('unknown이면 같은 키의 결과만 다시 조회하고 새 적용을 잠근다', async () => {
  let outcomeReads = 0;

  post.mockImplementation((url: string) => {
    if (url.endsWith('/preview')) {
      return Promise.resolve({
        data: {
          kind: 'cancel',
          allowed: true,
          refusal: null,
          effects: [],
          token: 'server-token',
        },
      });
    }
    if (url.endsWith('/outcome')) {
      outcomeReads += 1;
      return Promise.resolve({ data: { state: 'unknown', amendmentId: null } });
    }

    return Promise.reject(new Error('response lost'));
  });

  renderPreview();
  fireEvent.click(screen.getByRole('button', { name: '영향 미리보기' }));
  await screen.findByText('Core 미리보기: 현재 조건에서 가능');
  fireEvent.change(screen.getByLabelText('작업 사유'), {
    target: { value: '취소 확인' },
  });
  fireEvent.click(screen.getByRole('button', { name: '선택 상품 취소 적용' }));
  await screen.findByText(/적용 결과를 받지 못했습니다/);

  const stored = JSON.parse(
    window.sessionStorage.getItem(`cs-cancel-outcome:${orderId}`) ?? '{}'
  );
  expect(stored.version).toBe(2);
  expect(stored.key).toBe(key);
  expect(stored.body.edit.kind).toBe('cancel');
  expect(JSON.stringify(stored)).not.toContain('상품 A');

  fireEvent.click(screen.getByRole('button', { name: '같은 작업 결과 확인' }));
  await screen.findByText(/결과 모름: 미실행의 증거가 아닙니다/);
  fireEvent.click(screen.getByRole('button', { name: '같은 작업 결과 확인' }));
  await waitFor(() => expect(outcomeReads).toBe(2));

  expect(
    screen.queryByRole('button', { name: '같은 작업 다시 보내기' })
  ).toBeNull();
  expect(screen.queryByRole('button', { name: '선택 상품 취소 적용' })).toBeNull();
  expect(
    screen
      .getByRole('button', { name: '영향 미리보기' })
      .hasAttribute('disabled')
  ).toBe(true);
  expect(
    post.mock.calls.filter(([url]) => url.endsWith('/order-edits'))
  ).toHaveLength(1);
  expect(
    window.sessionStorage.getItem(`cs-cancel-outcome:${orderId}`)
  ).toContain(key);

  fireEvent.click(
    screen.getByRole('button', { name: '담당자에게 넘길 내용 표시' })
  );
  const handoff = screen.getByRole('note').textContent ?? '';
  expect(handoff).toContain(orderId);
  expect(handoff).toContain('상품 취소(cancel)');
  expect(handoff).toContain('확인 시각');
  expect(handoff).not.toContain(key);
});

it('탭 복구 뒤 pending과 unknown을 조회해도 apply를 다시 보내지 않는다', async () => {
  const body = {
    salesOrderId: orderId,
    edit: {
      kind: 'cancel',
      cancelReason: 'OUT_OF_STOCK',
      lines: [{ salesOrderLineId: lineId, quantity: 2 }],
    },
    previewToken: 'stored-token',
    reason: '품절 확인',
    reasonCode: 'OUT_OF_STOCK',
  };
  window.sessionStorage.setItem(
    `cs-cancel-outcome:${orderId}`,
    JSON.stringify({ version: 2, orderId, key, body })
  );
  let outcomeReads = 0;
  post.mockImplementation((url: string) => {
    if (url.endsWith('/outcome')) {
      outcomeReads += 1;
      return Promise.resolve({
        data: {
          state: outcomeReads === 1 ? 'pending' : 'unknown',
          amendmentId: outcomeReads === 1 ? key : null,
        },
      });
    }
    return Promise.reject(new Error('unexpected apply'));
  });

  renderPreview();
  fireEvent.click(
    await screen.findByRole('button', { name: '같은 작업 결과 확인' })
  );
  await screen.findByText(/정산·후속 처리 중입니다/);
  fireEvent.click(screen.getByRole('button', { name: '같은 작업 결과 확인' }));
  await screen.findByText(/결과 모름: 미실행의 증거가 아닙니다/);

  expect(
    post.mock.calls.filter(([url]) => url.endsWith('/order-edits'))
  ).toHaveLength(0);
  expect(
    window.sessionStorage.getItem(`cs-cancel-outcome:${orderId}`)
  ).toContain(key);
});

it('본문이 없는 구형 저장 키와 다른 담당자의 거절에서는 재전송을 열지 않는다', async () => {
  window.sessionStorage.setItem(
    `cs-cancel-outcome:${orderId}`,
    JSON.stringify({ version: 1, orderId, key })
  );
  post.mockResolvedValueOnce({ data: { state: 'unknown', amendmentId: null } });

  const view = renderPreview();
  fireEvent.click(
    await screen.findByRole('button', { name: '같은 작업 결과 확인' })
  );
  await screen.findByText(/결과 모름: 미실행의 증거가 아닙니다/);
  expect(
    screen.queryByRole('button', { name: '같은 작업 다시 보내기' })
  ).toBeNull();

  view.unmount();
  window.sessionStorage.setItem(
    `cs-cancel-outcome:${orderId}`,
    JSON.stringify({
      version: 2,
      orderId,
      key,
      body: {
        salesOrderId: orderId,
        edit: {
          kind: 'cancel',
          cancelReason: 'OTHER',
          lines: [{ salesOrderLineId: lineId, quantity: 1 }],
        },
        previewToken: 'stored-token',
        reason: '확인',
        reasonCode: 'OTHER',
      },
    })
  );
  post.mockRejectedValueOnce({ response: { status: 403 } });

  renderPreview();
  fireEvent.click(
    await screen.findByRole('button', { name: '같은 작업 결과 확인' })
  );
  await screen.findByText(/결과를 확인하지 못했습니다/);
  expect(
    screen.queryByRole('button', { name: '같은 작업 다시 보내기' })
  ).toBeNull();
  expect(
    window.sessionStorage.getItem(`cs-cancel-outcome:${orderId}`)
  ).toContain(key);
  expect(
    post.mock.calls.filter(([url]) => url.endsWith('/order-edits'))
  ).toHaveLength(0);
});

async function applyWithError(error: Error, paymentHref?: string) {
  post.mockImplementation((url: string) =>
    url.endsWith('/preview')
      ? Promise.resolve({
          data: {
            kind: 'cancel',
            allowed: true,
            refusal: null,
            effects: [],
            token: 'server-token',
          },
        })
      : Promise.reject(error)
  );

  renderPreview(false, paymentHref);
  fireEvent.click(screen.getByRole('button', { name: '영향 미리보기' }));
  await screen.findByText('Core 미리보기: 현재 조건에서 가능');
  fireEvent.change(screen.getByLabelText('작업 사유'), {
    target: { value: '상태 재확인 필요' },
  });
  await act(async () => {
    fireEvent.click(
      screen.getByRole('button', { name: '선택 상품 취소 적용' })
    );
  });
}

it('CustomError stale 409는 저장 키를 닫고 새 미리보기를 요구한다', async () => {
  await applyWithError(
    new CustomError({
      message: '미리보기 뒤 주문이 바뀌었습니다',
      statusCode: 409,
      response: { code: 'ORDER_EDIT_PREVIEW_STALE' },
    })
  );

  await screen.findByText(/미리보기 뒤 주문 상태가 바뀌었습니다/);
  expect(
    window.sessionStorage.getItem(`cs-cancel-outcome:${orderId}`)
  ).toBeNull();
  expect(
    screen.queryByRole('button', { name: '같은 작업 결과 확인' })
  ).toBeNull();
});

it.each([
  ['닫힌 주문', 409, 'ORDER_EDIT_ORDER_CLOSED'],
  ['권한 거절', 403, 'FORBIDDEN'],
] as const)(
  'CustomError %s는 확정 거절로 보이고 새 미리보기를 연다',
  async (_, statusCode, code) => {
    await applyWithError(
      new CustomError({
        message: `${code} 요청이 거절됐습니다`,
        statusCode,
        response: { code },
      })
    );

    await screen.findByText(`${code} 요청이 거절됐습니다`);
    expect(
      window.sessionStorage.getItem(`cs-cancel-outcome:${orderId}`)
    ).toBeNull();
    expect(
      screen.queryByRole('button', { name: '같은 작업 결과 확인' })
    ).toBeNull();
    expect(
      screen
        .getByRole('button', { name: '영향 미리보기' })
        .hasAttribute('disabled')
    ).toBe(false);
  }
);

it('적용이 셀메이트 출고로 거절되면 미리보기 거절과 같은 다음 길을 보이고, 입력을 바꾸면 지운다', async () => {
  await applyWithError(
    new CustomError({
      message: '셀메이트로 이미 나간 상품은 취소할 수 없습니다',
      statusCode: 409,
      response: { code: 'ORDER_EDIT_SELLMATE_SHIPPED' },
    }),
    '/payments/intent-1'
  );

  await screen.findByText('셀메이트로 이미 나간 상품은 취소할 수 없습니다');
  expect(screen.getByText(/^다음: 물건 회수는 셀메이트에서/)).toBeTruthy();
  expect(
    screen.getByRole('link', { name: '결제 상세 열기' }).getAttribute('href')
  ).toBe('/payments/intent-1');

  fireEvent.change(screen.getByLabelText('수량'), {
    target: { value: '2' },
  });
  expect(screen.queryByText(/^다음: /)).toBeNull();
  expect(screen.queryByRole('link', { name: '결제 상세 열기' })).toBeNull();
});

it.each([
  [
    '서버 오류',
    new CustomError({
      message: '서버 오류',
      statusCode: 500,
      response: { code: 'ERROR' },
    }),
  ],
  ['응답 없음', new Error('Network Error')],
  [
    '다른 편집 진행 중',
    new CustomError({
      message: '진행 중',
      statusCode: 409,
      response: { code: 'ORDER_EDIT_IN_PROGRESS' },
    }),
  ],
  [
    '키와 본문 불일치',
    new CustomError({
      message: '작업 키를 확인해 주세요',
      statusCode: 409,
      response: { code: 'FULFILLMENT_IDEMPOTENCY_MISMATCH' },
    }),
  ],
] as const)('%s은 같은 키의 결과가 확인될 때까지 잠근다', async (_, error) => {
  await applyWithError(error);

  await screen.findByText(/적용 결과를 받지 못했습니다/);
  expect(
    window.sessionStorage.getItem(`cs-cancel-outcome:${orderId}`)
  ).toContain(key);
  expect(
    screen.getByRole('button', { name: '같은 작업 결과 확인' })
  ).toBeTruthy();
  expect(
    screen
      .getByRole('button', { name: '영향 미리보기' })
      .hasAttribute('disabled')
  ).toBe(true);
});

it('401은 작업 키를 유지하고 재인증 뒤 결과 확인을 기다린다', async () => {
  await applyWithError(
    new CustomError({ message: '다시 로그인해주세요', statusCode: 401 })
  );

  await screen.findByText('다시 로그인해주세요');
  expect(
    window.sessionStorage.getItem(`cs-cancel-outcome:${orderId}`)
  ).toContain(key);
  expect(
    screen
      .getByRole('button', { name: '영향 미리보기' })
      .hasAttribute('disabled')
  ).toBe(true);
});

it('새로 연 같은 탭에서 저장된 키의 결과만 조회하고 적용은 다시 보내지 않는다', async () => {
  window.sessionStorage.setItem(
    `cs-cancel-outcome:${orderId}`,
    JSON.stringify({ version: 1, orderId, key })
  );
  post.mockResolvedValue({ data: { state: 'pending', amendmentId: key } });

  renderPreview();
  fireEvent.click(
    await screen.findByRole('button', { name: '같은 작업 결과 확인' })
  );

  await screen.findByText(/정산·후속 처리 중입니다/);
  expect(post).toHaveBeenCalledTimes(1);
  expect(post).toHaveBeenCalledWith(
    expect.stringMatching(/\/order-edits\/outcome$/),
    { salesOrderId: orderId, kind: 'cancel' },
    { headers: { 'Idempotency-Key': key }, timeout: 10_000 }
  );
  expect(
    screen
      .getByRole('button', { name: '영향 미리보기' })
      .hasAttribute('disabled')
  ).toBe(true);
});

it('apply의 settling은 주문 편집 기록으로만 보여 주고 환불 완료로 표시하지 않는다', async () => {
  post.mockImplementation((url: string) =>
    url.endsWith('/preview')
      ? Promise.resolve({
          data: {
            kind: 'cancel',
            allowed: true,
            refusal: null,
            effects: [],
            token: 'server-token',
          },
        })
      : Promise.resolve({
          data: { kind: 'cancel', amendmentId: key, status: 'settling' },
        })
  );

  renderPreview();
  fireEvent.click(screen.getByRole('button', { name: '영향 미리보기' }));
  await screen.findByText('Core 미리보기: 현재 조건에서 가능');
  fireEvent.change(screen.getByLabelText('작업 사유'), {
    target: { value: '고객 요청 확인' },
  });
  fireEvent.click(screen.getByRole('button', { name: '선택 상품 취소 적용' }));

  await screen.findByText(
    /상품 취소 편집이 기록됐습니다. 정산·후속 처리 중입니다./
  );
  expect(
    screen.getByText(/상품 취소 편집이 기록됐습니다. 정산·후속 처리 중입니다./)
      .textContent
  ).toContain('환불·정산 완료는 주문 상태에서 별도로 확인하세요.');
  expect(screen.queryByText(/\(settling\)/)).toBeNull();
  expect(screen.queryByText('환불이 완료되었습니다.')).toBeNull();
});

it('다른 actor의 결과 조회 거절은 저장 키를 유지하고 새 적용을 막는다', async () => {
  window.sessionStorage.setItem(
    `cs-cancel-outcome:${orderId}`,
    JSON.stringify({ version: 1, orderId, key })
  );
  post.mockRejectedValue({ response: { status: 403 } });

  renderPreview();
  fireEvent.click(
    await screen.findByRole('button', { name: '같은 작업 결과 확인' })
  );

  await screen.findByText(/결과를 확인하지 못했습니다/);
  expect(
    window.sessionStorage.getItem(`cs-cancel-outcome:${orderId}`)
  ).toContain(key);
  expect(
    screen
      .getByRole('button', { name: '영향 미리보기' })
      .hasAttribute('disabled')
  ).toBe(true);
  expect(post).toHaveBeenCalledTimes(1);
  expect(post.mock.calls[0][0]).toMatch(/\/order-edits\/outcome$/);
});
