/** @jest-environment jsdom */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { client } from '@/lib/api/client';
import { CustomError } from '@/lib/api/customError';
import { RecipientPreview } from './recipient-preview';

jest.mock('@/lib/api/client', () => ({ client: { post: jest.fn() } }));

// Jest replaces the transport method; this reference never uses a receiver.
// eslint-disable-next-line @typescript-eslint/unbound-method
const post = jest.mocked(client.post);
const orderId = '11111111-1111-4111-8111-111111111111';
const key = '22222222-2222-4222-8222-222222222222';
const secret = 'acme-secret-123';

function renderPreview() {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <RecipientPreview orderId={orderId} closed={false} />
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

it('주문을 열기만 할 때 preview 0이고 현관 비밀번호만 명시적으로 미리본다', async () => {
  post.mockResolvedValue({
    data: {
      kind: 'recipient',
      allowed: true,
      refusal: null,
      effects: [{ text: `다른 주문에도 바뀜 ${secret}`, tone: 'neutral' }],
      token: 'preview-token',
    },
  });

  renderPreview();
  expect(post).not.toHaveBeenCalled();

  fireEvent.click(screen.getByRole('checkbox', { name: '받는 분·주소 변경' }));
  fireEvent.click(
    screen.getByRole('checkbox', { name: '공동현관 비밀번호 변경' })
  );
  fireEvent.change(screen.getByLabelText('공동현관 비밀번호'), {
    target: { value: secret },
  });
  fireEvent.click(screen.getByRole('button', { name: '영향 미리보기' }));

  await waitFor(() => expect(post).toHaveBeenCalledTimes(1));
  expect(post.mock.calls[0]?.[1]).toEqual({
    salesOrderId: orderId,
    edit: { kind: 'recipient', entrancePassword: secret },
  });
  expect(screen.getByText('다른 주문에도 바뀜 ••••')).toBeTruthy();
  expect(screen.queryByText(secret)).toBeNull();
  expect(screen.getByLabelText('공동현관 비밀번호').getAttribute('type')).toBe(
    'password'
  );
});

it('주소 변경은 필수 다섯 필드를 보내고 합포·옛 출력물 안내를 그대로 보인다', async () => {
  post.mockResolvedValue({
    data: {
      kind: 'recipient',
      allowed: true,
      refusal: null,
      effects: [
        { text: '합포 상자의 다른 주문에도 바뀝니다', tone: 'neutral' },
        { text: '기존 출력물은 옛 주소입니다', tone: 'neutral' },
      ],
      token: 'preview-token',
    },
  });

  renderPreview();
  const values = {
    '받는 분': 'acme recipient',
    연락처: '010-0000-0000',
    우편번호: '00000',
    '도로명 주소': 'acme road',
    '상세 주소': 'acme unit',
  };

  for (const [label, value] of Object.entries(values)) {
    fireEvent.change(screen.getByLabelText(label), { target: { value } });
  }
  fireEvent.click(screen.getByRole('button', { name: '영향 미리보기' }));

  await waitFor(() => expect(post).toHaveBeenCalledTimes(1));
  expect(post.mock.calls[0]?.[1]).toEqual({
    salesOrderId: orderId,
    edit: {
      kind: 'recipient',
      recipientSnapshot: {
        recipientName: values['받는 분'],
        phone: values.연락처,
        postalCode: values.우편번호,
        roadAddress: values['도로명 주소'],
        detailAddress: values['상세 주소'],
      },
    },
  });
  expect(screen.getByText('합포 상자의 다른 주문에도 바뀝니다')).toBeTruthy();
  expect(screen.getByText('기존 출력물은 옛 주소입니다')).toBeTruthy();
});

it('적용 전 저장값에 PII가 없고 새로고침 뒤 같은 키의 outcome만 읽는다', async () => {
  post.mockImplementation((url: string) => {
    if (url.endsWith('/preview')) {
      return Promise.resolve({
        data: {
          kind: 'recipient',
          allowed: true,
          refusal: null,
          effects: [],
          token: 'preview-token',
        },
      });
    }
    if (url.endsWith('/outcome')) {
      return Promise.resolve({ data: { state: 'unknown', amendmentId: null } });
    }
    return new Promise(() => {});
  });

  const view = renderPreview();
  fireEvent.click(screen.getByRole('checkbox', { name: '받는 분·주소 변경' }));
  fireEvent.click(
    screen.getByRole('checkbox', { name: '공동현관 비밀번호 변경' })
  );
  fireEvent.change(screen.getByLabelText('공동현관 비밀번호'), {
    target: { value: secret },
  });
  fireEvent.change(screen.getByLabelText('작업 사유'), {
    target: { value: 'acme test' },
  });
  fireEvent.click(screen.getByRole('button', { name: '영향 미리보기' }));
  await screen.findByText('Core 미리보기: 현재 조건에서 가능');
  fireEvent.click(screen.getByRole('button', { name: '수령인 정보 적용' }));

  await waitFor(() => expect(post).toHaveBeenCalledTimes(2));
  const stored = window.sessionStorage.getItem(
    `cs-recipient-outcome:${orderId}`
  );
  expect(stored).toBeTruthy();
  const parsed = JSON.parse(stored!) as Record<string, unknown>;
  expect(parsed.orderId).toBe(orderId);
  expect(parsed.key).toBe(key);
  expect(parsed.kind).toBe('recipient');
  expect(typeof parsed.at).toBe('number');
  expect(Object.keys(parsed).sort()).toEqual(['at', 'key', 'kind', 'orderId']);
  expect(stored).not.toContain(secret);

  view.unmount();
  renderPreview();
  fireEvent.click(screen.getByRole('button', { name: '같은 작업 결과 확인' }));

  await waitFor(() => expect(post).toHaveBeenCalledTimes(3));
  expect(post.mock.calls[2]?.[1]).toEqual({
    salesOrderId: orderId,
    kind: 'recipient',
  });
  expect(post.mock.calls[2]?.[2]?.headers?.['Idempotency-Key']).toBe(key);
  expect(screen.getByText(/결과 모름: 미실행의 증거가 아닙니다/)).toBeTruthy();
  expect(screen.queryByRole('button', { name: '수령인 정보 적용' })).toBeNull();
  expect(
    screen
      .getByRole('button', { name: '영향 미리보기' })
      .hasAttribute('disabled')
  ).toBe(true);
});

it('stale 409이면 입력을 보존하고 재미리보기로 이어간다', async () => {
  post
    .mockResolvedValueOnce({
      data: {
        kind: 'recipient',
        allowed: true,
        refusal: null,
        effects: [],
        token: 'preview-token',
      },
    })
    .mockRejectedValueOnce(
      new CustomError({
        message: 'stale',
        statusCode: 409,
        response: { code: 'ORDER_EDIT_PREVIEW_STALE', message: 'stale' },
      })
    );

  renderPreview();
  const values = {
    '받는 분': 'acme recipient',
    연락처: '010-0000-0000',
    우편번호: '00000',
    '도로명 주소': 'acme road',
    '상세 주소': 'acme unit',
  };
  for (const [label, value] of Object.entries(values)) {
    fireEvent.change(screen.getByLabelText(label), { target: { value } });
  }
  fireEvent.change(screen.getByLabelText('작업 사유'), {
    target: { value: 'acme test' },
  });
  fireEvent.click(screen.getByRole('button', { name: '영향 미리보기' }));
  await screen.findByText('Core 미리보기: 현재 조건에서 가능');
  fireEvent.click(screen.getByRole('button', { name: '수령인 정보 적용' }));

  await screen.findByText(/미리보기 뒤 주문 상태가 바뀌었습니다/);
  for (const [label, value] of Object.entries(values)) {
    expect(screen.getByLabelText<HTMLInputElement>(label).value).toBe(value);
  }
  expect(
    window.sessionStorage.getItem(`cs-recipient-outcome:${orderId}`)
  ).toBeNull();
  expect(
    screen
      .getByRole('button', { name: '영향 미리보기' })
      .hasAttribute('disabled')
  ).toBe(false);
});

it('확정 거절은 비밀번호를 가린 서버 사유와 다음 길을 보이고 입력을 보존한다', async () => {
  post
    .mockResolvedValueOnce({
      data: {
        kind: 'recipient',
        allowed: true,
        refusal: null,
        effects: [],
        token: 'preview-token',
      },
    })
    .mockRejectedValueOnce(
      new CustomError({
        message: 'refused',
        statusCode: 409,
        response: {
          code: 'ORDER_EDIT_BOX_IN_WORK',
          message: `상자 작업 중 ${secret}`,
        },
      })
    );

  renderPreview();
  fireEvent.click(screen.getByRole('checkbox', { name: '받는 분·주소 변경' }));
  fireEvent.click(
    screen.getByRole('checkbox', { name: '공동현관 비밀번호 변경' })
  );
  fireEvent.change(screen.getByLabelText('공동현관 비밀번호'), {
    target: { value: secret },
  });
  fireEvent.change(screen.getByLabelText('작업 사유'), {
    target: { value: 'acme test' },
  });
  fireEvent.click(screen.getByRole('button', { name: '영향 미리보기' }));
  await screen.findByText('Core 미리보기: 현재 조건에서 가능');
  fireEvent.click(screen.getByRole('button', { name: '수령인 정보 적용' }));

  expect(await screen.findByText(/상자 작업 중 ••••/)).toBeTruthy();
  expect(screen.getByText(/다음: 상자·출고 상태를 확인/)).toBeTruthy();
  expect(
    screen.getByLabelText<HTMLInputElement>('공동현관 비밀번호').value
  ).toBe(secret);
  expect(screen.queryByText(secret)).toBeNull();
});
