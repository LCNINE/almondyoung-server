/** @jest-environment jsdom */
import { useState, type ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';

jest.mock('@/lib/api/domains', () => ({ orders: { salesOrders: {} } }));
jest.mock('@/lib/api/domains/orders/order-cs.client', () => ({
  orderCsClient: { contacts: jest.fn(), createContact: jest.fn() },
}));
jest.mock('@/components/auth/can', () => ({
  Can: ({ children }: { children: ReactNode }) => <>{children}</>,
}));
jest.mock('@/features/order/fulfillments/detail/operation-operator', () => ({
  useOperatorNames: () => () => '박직원',
}));
jest.mock('@/lib/services/auth/queries', () => ({
  useMe: () => ({ data: { id: 'user-a' } }),
}));
jest.mock('sonner', () => ({
  toast: { success: jest.fn(), error: jest.fn() },
}));

import { toast } from 'sonner';
import { orderCsClient } from '@/lib/api/domains/orders/order-cs.client';
import { ContactLog } from './contact-log';
import { emptyContactDraft } from './cs-drafts';

let next = 0;
beforeEach(() => {
  next = 0;
  window.sessionStorage.clear();
  Object.defineProperty(globalThis.crypto, 'randomUUID', {
    configurable: true,
    value: () => `id-${(next += 1)}`,
  });
  jest.mocked(toast.error).mockReset();
  jest.mocked(orderCsClient.contacts).mockReset().mockResolvedValue([]);
  jest.mocked(orderCsClient.createContact).mockReset();
});

function Host() {
  const [draft, setDraft] = useState(emptyContactDraft);
  return <ContactLog salesOrderId="o1" draft={draft} onDraft={setDraft} />;
}
const show = () =>
  render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <Host />
    </QueryClientProvider>
  );
const save = () =>
  fireEvent.click(screen.getByRole('button', { name: '남기기' }));
const sent = () =>
  jest.mocked(orderCsClient.createContact).mock.calls.map(([d]) => d);

function RecoverableHost() {
  const [draft, setDraft] = useState(emptyContactDraft);
  return (
    <ContactLog
      salesOrderId="o1"
      draft={draft}
      onDraft={setDraft}
      showRecords={false}
      recoveryMode
    />
  );
}

const showRecoverable = () =>
  render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <RecoverableHost />
    </QueryClientProvider>
  );

const writeContact = () => {
  fireEvent.click(screen.getByRole('button', { name: '통화함' }));
  fireEvent.change(screen.getByLabelText('연락 내용'), {
    target: { value: '확인한 내용' },
  });
};

it('CS 입력은 연락 유형을 직접 고르기 전에는 저장할 수 없다', () => {
  showRecoverable();

  expect(
    screen.getByRole<HTMLButtonElement>('button', { name: '남기기' }).disabled
  ).toBe(true);
  expect(
    screen
      .getByRole<HTMLButtonElement>('button', { name: '통화함' })
      .getAttribute('aria-pressed')
  ).toBe('false');
});

it('CS 관리 입력은 바깥 유형 선택을 쓰므로 연락 유형 단추를 중복으로 그리지 않는다', () => {
  const HiddenOutcomes = () => {
    const [draft, setDraft] = useState(emptyContactDraft);
    return (
      <ContactLog
        salesOrderId="o1"
        draft={draft}
        onDraft={setDraft}
        showRecords={false}
        recoveryMode
        hideOutcomePicker
      />
    );
  };

  render(
    <QueryClientProvider client={new QueryClient()}>
      <HiddenOutcomes />
    </QueryClientProvider>
  );

  expect(screen.queryByRole('button', { name: '통화함' })).toBeNull();
  expect(screen.queryByRole('button', { name: '부재' })).toBeNull();
  expect(
    screen.getByRole<HTMLButtonElement>('button', { name: '남기기' }).disabled
  ).toBe(true);
});

it('CS 관리 입력은 평상시 통합 목록의 연락 조회를 중복하지 않는다', async () => {
  showRecoverable();

  await Promise.resolve();
  expect(orderCsClient.contacts).not.toHaveBeenCalled();
});

it('통합 목록이 읽을 때 기존 입력은 연락 조회를 중복 실행하지 않는다', async () => {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const DraftOnly = () => {
    const [draft, setDraft] = useState(emptyContactDraft);
    return (
      <ContactLog
        salesOrderId="o1"
        draft={draft}
        onDraft={setDraft}
        showRecords={false}
      />
    );
  };

  render(
    <QueryClientProvider client={client}>
      <DraftOnly />
    </QueryClientProvider>
  );

  expect(screen.getByRole('button', { name: '남기기' })).toBeTruthy();
  await Promise.resolve();
  expect(orderCsClient.contacts).not.toHaveBeenCalled();
});

it.each([502, 504, null])(
  'CS 입력에서 상태 %s 결과 불명은 원문을 잠그고 같은 id로 확인한다',
  async (status) => {
    jest
      .mocked(orderCsClient.createContact)
      .mockRejectedValueOnce(
        status === null ? new Error('Network Error') : { statusCode: status }
      );
    jest.mocked(orderCsClient.createContact).mockResolvedValueOnce();
    showRecoverable();
    writeContact();
    save();

    await waitFor(() => expect(sent()).toHaveLength(1));
    const first = sent()[0];
    await waitFor(() =>
      expect(screen.getByRole('button', { name: '다시 확인' })).toBeTruthy()
    );
    expect(screen.getByLabelText<HTMLInputElement>('연락 내용').disabled).toBe(
      true
    );
    expect(
      screen.getByRole<HTMLButtonElement>('button', { name: '통화함' }).disabled
    ).toBe(true);
    expect(
      screen.getByLabelText<HTMLInputElement>('다시 연락할 날').disabled
    ).toBe(true);

    fireEvent.click(screen.getByRole('button', { name: '다시 확인' }));
    await waitFor(() => expect(sent()).toHaveLength(2));
    expect(sent()[1]).toEqual(first);
  }
);

it.each([400, 403, 404, 409])(
  'CS 입력에서 상태 %s 거절은 편집을 잠그지 않는다',
  async (status) => {
    jest
      .mocked(orderCsClient.createContact)
      .mockRejectedValueOnce({ statusCode: status });
    showRecoverable();
    writeContact();
    save();

    await waitFor(() => expect(sent()).toHaveLength(1));
    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    expect(screen.getByLabelText<HTMLInputElement>('연락 내용').disabled).toBe(
      false
    );
    expect(screen.queryByRole('button', { name: '다시 확인' })).toBeNull();
  }
);

it('CS 입력은 보내기 전 결과 불명과 원문을 저장해 다시 마운트해도 같은 id로 확인한다', async () => {
  let rejectSend: (reason: Error) => void = () => {};
  jest.mocked(orderCsClient.createContact).mockImplementationOnce(
    () =>
      new Promise((_, reject) => {
        rejectSend = reject;
      })
  );
  const view = showRecoverable();
  writeContact();
  save();

  await waitFor(() => expect(sent()).toHaveLength(1));
  const first = sent()[0];
  expect(window.sessionStorage.getItem('cs-contact:user-a:o1')).toContain(
    first.id
  );
  expect(window.sessionStorage.getItem('cs-contact:user-a:o1')).toContain(
    '확인한 내용'
  );

  rejectSend(new Error('Network Error'));
  await waitFor(() =>
    expect(screen.getByRole('button', { name: '다시 확인' })).toBeTruthy()
  );
  view.unmount();
  jest.mocked(orderCsClient.createContact).mockResolvedValueOnce();
  showRecoverable();

  expect(screen.getByLabelText<HTMLInputElement>('연락 내용').disabled).toBe(
    true
  );
  fireEvent.click(screen.getByRole('button', { name: '다시 확인' }));
  await waitFor(() => expect(sent()).toHaveLength(2));
  expect(sent()[1]).toEqual(first);
});

it('연락 저장 중 다른 입력으로 옮겨도 성공 결과를 초안과 저장소에 반영한다', async () => {
  let finishSend: () => void = () => {};
  jest.mocked(orderCsClient.createContact).mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        finishSend = resolve;
      })
  );

  function SwitchingHost() {
    const [draft, setDraft] = useState(emptyContactDraft);
    const [showContact, setShowContact] = useState(true);

    return (
      <>
        <button type="button" onClick={() => setShowContact(!showContact)}>
          입력 바꾸기
        </button>
        {showContact && (
          <ContactLog
            salesOrderId="o1"
            draft={draft}
            onDraft={setDraft}
            showRecords={false}
            recoveryMode
          />
        )}
      </>
    );
  }

  render(
    <QueryClientProvider client={new QueryClient()}>
      <SwitchingHost />
    </QueryClientProvider>
  );
  writeContact();
  save();
  await waitFor(() => expect(sent()).toHaveLength(1));
  fireEvent.click(screen.getByRole('button', { name: '입력 바꾸기' }));

  await act(async () => finishSend());
  fireEvent.click(screen.getByRole('button', { name: '입력 바꾸기' }));

  await waitFor(() =>
    expect(screen.getByLabelText<HTMLInputElement>('연락 내용').value).toBe('')
  );
  expect(window.sessionStorage.getItem('cs-contact:user-a:o1')).toBeNull();
});

it('CS 입력은 다시 확인도 모르면 목록의 같은 id를 찾아 저장 완료로 끝낸다', async () => {
  jest
    .mocked(orderCsClient.createContact)
    .mockRejectedValue({ statusCode: 504 });
  showRecoverable();
  writeContact();
  save();
  await screen.findByRole('button', { name: '다시 확인' });
  fireEvent.click(screen.getByRole('button', { name: '다시 확인' }));
  const check = await screen.findByRole('button', { name: '목록에서 확인' });
  jest.mocked(orderCsClient.contacts).mockResolvedValueOnce([
    {
      id: sent()[0].id,
      outcome: 'reached',
      authorId: 'user-a',
      at: '2026-12-24T00:00:00.000Z',
      followUpOn: null,
      body: '확인한 내용',
    },
  ]);
  fireEvent.click(check);

  await waitFor(() =>
    expect(screen.getByLabelText<HTMLInputElement>('연락 내용').value).toBe('')
  );
  expect(window.sessionStorage.getItem('cs-contact:user-a:o1')).toBeNull();
});

it('CS 입력은 목록에 같은 id가 없으면 같은 id를 유지해 수정하고 늦은 저장의 409를 안내한다', async () => {
  jest
    .mocked(orderCsClient.createContact)
    .mockRejectedValueOnce({ statusCode: 502 });
  jest
    .mocked(orderCsClient.createContact)
    .mockRejectedValueOnce({ statusCode: 504 });
  jest
    .mocked(orderCsClient.createContact)
    .mockRejectedValueOnce({ statusCode: 409 });
  showRecoverable();
  writeContact();
  save();
  await screen.findByRole('button', { name: '다시 확인' });
  fireEvent.click(screen.getByRole('button', { name: '다시 확인' }));
  await screen.findByRole('button', { name: '목록에서 확인' });
  jest.mocked(orderCsClient.contacts).mockResolvedValueOnce([]);
  fireEvent.click(screen.getByRole('button', { name: '목록에서 확인' }));

  await waitFor(() =>
    expect(screen.getByLabelText<HTMLInputElement>('연락 내용').disabled).toBe(
      false
    )
  );
  fireEvent.change(screen.getByLabelText('연락 내용'), {
    target: { value: '새로 확인한 내용' },
  });
  jest.mocked(orderCsClient.contacts).mockResolvedValueOnce([
    {
      id: sent()[0].id,
      outcome: 'reached',
      authorId: 'user-a',
      at: '2026-12-24T00:00:00.000Z',
      followUpOn: null,
      body: '확인한 내용',
    },
  ]);
  save();
  await screen.findByText(/앞에 쓰신 글이 이미 저장됐습니다/);
  expect(sent()[2].id).toBe(sent()[0].id);
  expect(screen.getByLabelText<HTMLInputElement>('연락 내용').value).toBe(
    '새로 확인한 내용'
  );

  jest.mocked(orderCsClient.createContact).mockResolvedValueOnce();
  save();
  await waitFor(() => expect(sent()).toHaveLength(4));
  expect(sent()[3].id).not.toBe(sent()[0].id);
});

it('CS 입력은 목록 읽기가 실패하면 결과 불명 잠금을 유지한다', async () => {
  jest
    .mocked(orderCsClient.createContact)
    .mockRejectedValue({ statusCode: 502 });
  showRecoverable();
  writeContact();
  save();
  await screen.findByRole('button', { name: '다시 확인' });
  fireEvent.click(screen.getByRole('button', { name: '다시 확인' }));
  await screen.findByRole('button', { name: '목록에서 확인' });
  jest
    .mocked(orderCsClient.contacts)
    .mockRejectedValueOnce(new Error('read failed'));
  fireEvent.click(screen.getByRole('button', { name: '목록에서 확인' }));

  await screen.findByText(/연락 목록을 다시 읽지 못했습니다/);
  expect(screen.getByLabelText<HTMLInputElement>('연락 내용').disabled).toBe(
    true
  );
});

it('CS 입력은 502 뒤 재확인이 403이어도 첫 저장 결과를 모른 채 같은 id를 잠근다', async () => {
  jest
    .mocked(orderCsClient.createContact)
    .mockRejectedValueOnce({ statusCode: 502 });
  jest
    .mocked(orderCsClient.createContact)
    .mockRejectedValueOnce({ statusCode: 403 });
  showRecoverable();
  writeContact();
  save();
  await screen.findByRole('button', { name: '다시 확인' });
  fireEvent.click(screen.getByRole('button', { name: '다시 확인' }));

  await screen.findByRole('button', { name: '목록에서 확인' });
  expect(sent()[1].id).toBe(sent()[0].id);
  expect(screen.getByLabelText<HTMLInputElement>('연락 내용').disabled).toBe(
    true
  );
  expect(screen.getByText(/권한 관리자에게 확인을 부탁해 주세요/)).toBeTruthy();
});

it('응답을 못 받으면 글을 두고 다시 눌러도 같은 요청 id 로 보낸다', async () => {
  jest
    .mocked(orderCsClient.createContact)
    .mockRejectedValueOnce(new Error('Network Error'));
  jest.mocked(orderCsClient.createContact).mockResolvedValueOnce();
  show();
  fireEvent.click(screen.getByRole('button', { name: '통화함' }));
  fireEvent.change(screen.getByLabelText('연락 내용'), {
    target: { value: ' 동의 ' },
  });
  save();
  await waitFor(() =>
    expect(toast.error).toHaveBeenCalledWith(
      expect.stringContaining('한 번만 남습니다')
    )
  );
  expect(screen.getByLabelText<HTMLInputElement>('연락 내용').value).toBe(
    ' 동의 '
  );
  save();
  await waitFor(() => expect(sent()).toHaveLength(2));
  expect(sent()[0]).toMatchObject({
    salesOrderId: 'o1',
    outcome: 'reached',
    body: '동의',
    followUpOn: null,
  });
  expect(sent()[1].id).toBe(sent()[0].id);
  // 저장되면 비우고 다음 글은 새 id 다
  await waitFor(() =>
    expect(screen.getByLabelText<HTMLInputElement>('연락 내용').value).toBe('')
  );
  fireEvent.click(screen.getByRole('button', { name: '부재' }));
  save();
  await waitFor(() => expect(sent()).toHaveLength(3));
  expect(sent()[2].id).not.toBe(sent()[0].id);
});

it('실패한 뒤 내용을 고치면 다른 요청이다', async () => {
  jest.mocked(orderCsClient.createContact).mockRejectedValue(new Error('x'));
  show();
  fireEvent.click(screen.getByRole('button', { name: '통화함' }));
  save();
  await waitFor(() => expect(sent()).toHaveLength(1));
  await waitFor(() => expect(toast.error).toHaveBeenCalled());
  fireEvent.change(screen.getByLabelText('연락 내용'), {
    target: { value: '고침' },
  });
  save();
  await waitFor(() => expect(sent()).toHaveLength(2));
  expect(sent()[1].id).not.toBe(sent()[0].id);
});

it('결과를 고르지 않으면 남길 수 없다', async () => {
  show();
  expect(
    screen.getByRole<HTMLButtonElement>('button', { name: '남기기' }).disabled
  ).toBe(true);
  await screen.findByText('아직 연락 기록이 없습니다.');
});

it('못 읽으면 «없음»이 아니라 못 읽었다고 하고 다시 읽는다', async () => {
  jest.mocked(orderCsClient.contacts).mockRejectedValueOnce(new Error('x'));
  show();
  await screen.findByText('연락 기록을 불러오지 못했습니다.');
  expect(screen.queryByText('아직 연락 기록이 없습니다.')).toBeNull();
  jest.mocked(orderCsClient.contacts).mockResolvedValue([
    {
      id: '1',
      outcome: 'no_answer',
      authorId: 'a',
      at: '2026-11-24T00:00:00Z',
      followUpOn: '2000-01-01',
      body: '',
    },
    {
      id: '2',
      outcome: 'reached',
      authorId: 'a',
      at: '2026-11-23T00:00:00Z',
      followUpOn: '2000-01-02',
      body: '둘째',
    },
  ]);
  fireEvent.click(screen.getByRole('button', { name: '다시 시도' }));
  await screen.findByText('둘째');
  // 다시 연락할 날은 가장 최근 기록 것만
  expect(screen.getByText('01-01 다시 연락 — 지남')).toBeTruthy();
  expect(screen.queryByText(/01-02/)).toBeNull();
});
