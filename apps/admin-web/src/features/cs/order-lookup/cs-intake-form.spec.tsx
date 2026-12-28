/** @jest-environment jsdom */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useState, type ComponentProps } from 'react';
import { CsIntakeForm } from './cs-intake-form';

const mockMutate = jest.fn();
let mockUserId = 'user-a';
let mockCanRead = false;
let mockCanWrite = true;
let mockCanWriteStatus: 'ready' | 'pending' = 'ready';

jest.mock('@/lib/services/auth/queries', () => ({
  useMe: () => ({ data: { id: mockUserId }, isPending: false, isError: false }),
}));
jest.mock('@/hooks/use-permission', () => ({
  useCan: () => ({ status: 'ready', allowed: mockCanRead }),
  useCanRun: () => ({ status: mockCanWriteStatus, allowed: mockCanWrite }),
}));
jest.mock('@/components/auth/can', () => ({
  Can: ({
    children,
    fallback,
  }: {
    children: React.ReactNode;
    fallback?: React.ReactNode;
  }) => (mockCanWrite ? children : fallback),
}));
jest.mock('@/lib/services/cs-intakes/mutations', () => ({
  useCreateCsIntake: () => ({ mutateAsync: mockMutate, isPending: false }),
}));

const saved = jest.fn();
const checkLinked = jest.fn();
const selected = jest.fn();
let nextId = 0;

function mount(orderId = 'order-a') {
  return render(
    <CsIntakeForm
      orderId={orderId}
      onSaved={saved}
      onCheckLinked={checkLinked}
      onSelectLinked={selected}
    />
  );
}

type IntakeRequest = NonNullable<
  ComponentProps<typeof CsIntakeForm>['intakeRequest']
>;

const intakeRequest: IntakeRequest = {
  orderId: 'order-a',
  reason: 'order_edit',
  id: 1,
};

function intakeView(request: IntakeRequest = intakeRequest) {
  return (
    <CsIntakeForm
      orderId="order-a"
      intakeRequest={request}
      onSaved={saved}
      onCheckLinked={checkLinked}
      onSelectLinked={selected}
    />
  );
}

function fill() {
  fireEvent.change(screen.getByRole('textbox', { name: '상담 제목' }), {
    target: { value: '  문의  ' },
  });
  fireEvent.click(screen.getByRole('radio', { name: '처리 중' }));
  fireEvent.change(screen.getByRole('combobox', { name: '문의 사유' }), {
    target: { value: 'shipping' },
  });
}

beforeEach(() => {
  Object.defineProperty(globalThis.crypto, 'randomUUID', {
    configurable: true,
    value: () =>
      `11111111-1111-4111-8111-${String(++nextId).padStart(12, '0')}`,
  });
  window.sessionStorage.clear();
  mockMutate.mockReset();
  saved.mockReset();
  checkLinked.mockReset();
  selected.mockReset();
  mockUserId = 'user-a';
  mockCanRead = false;
  mockCanWrite = true;
  mockCanWriteStatus = 'ready';
});

it('보류 접수 요청은 정해진 제목만 새 초안에 넣고 클릭만으로 저장하지 않는다', async () => {
  render(intakeView());

  expect(
    await screen.findByRole('textbox', { name: '상담 제목' })
  ).toHaveProperty('value', '발송 보류 · 주문 수정');
  expect(screen.getByRole('textbox', { name: '처리 내용' })).toHaveProperty(
    'value',
    ''
  );
  expect(screen.getByRole('combobox', { name: '문의 사유' })).toHaveProperty(
    'value',
    'order_change'
  );
  expect(screen.getByRole('button', { name: 'CS 건 저장' })).toHaveProperty(
    'disabled',
    true
  );
  expect(mockMutate).not.toHaveBeenCalled();
});

it('일반 보류에서 시작하면 문의 사유는 직원이 직접 고른다', async () => {
  render(intakeView({ ...intakeRequest, reason: 'standard' }));

  expect(
    await screen.findByRole('combobox', { name: '문의 사유' })
  ).toHaveProperty('value', '');
  expect(
    screen.getByText('문의 사유를 선택해야 저장할 수 있습니다.')
  ).toBeTruthy();
  expect(screen.getByText(/불량·파손·오배송·누락/)).toBeTruthy();
  expect(screen.getByText(/상품에 문제가 없는 경우/)).toBeTruthy();
  expect(mockMutate).not.toHaveBeenCalled();
});

it('사유 없는 옛 결과 불명 초안은 같은 본문으로 다시 확인한다', async () => {
  window.sessionStorage.setItem(
    'cs-intake:user-a:order-a',
    JSON.stringify({
      userId: 'user-a',
      orderId: 'order-a',
      intakeId: '11111111-1111-4111-8111-111111111111',
      subject: '옛 초안',
      description: '옛 본문',
      initialStatus: 'open',
      priority: 'normal',
      createdAt: Date.now(),
      outcomeUnknown: true,
    })
  );
  mockMutate.mockRejectedValueOnce(new Error('network'));
  mount();

  expect(screen.getByRole('combobox', { name: '문의 사유' })).toHaveProperty(
    'disabled',
    true
  );
  fireEvent.click(screen.getByRole('button', { name: '같은 접수 다시 확인' }));
  await waitFor(() => expect(mockMutate).toHaveBeenCalledTimes(1));
  expect(mockMutate.mock.calls[0][0]).toMatchObject({
    intakeId: '11111111-1111-4111-8111-111111111111',
    subject: '옛 초안',
    description: '옛 본문',
  });
  expect(mockMutate.mock.calls[0][0]).not.toHaveProperty('contactReason');
});

it('모르는 사유의 결과 불명 초안은 글과 ID를 남기고 원문 재시도를 지킨다', async () => {
  window.sessionStorage.setItem(
    'cs-intake:user-a:order-a',
    JSON.stringify({
      userId: 'user-a',
      orderId: 'order-a',
      intakeId: '11111111-1111-4111-8111-111111111111',
      subject: '쓰던 제목',
      description: '쓰던 본문',
      initialStatus: 'open',
      priority: 'normal',
      contactReason: 'future_reason',
      createdAt: Date.now(),
      outcomeUnknown: true,
    })
  );
  mockMutate.mockRejectedValueOnce(new Error('network'));
  mount();

  expect(screen.getByRole('textbox', { name: '상담 제목' })).toHaveProperty(
    'value',
    '쓰던 제목'
  );
  expect(screen.getByRole('textbox', { name: '처리 내용' })).toHaveProperty(
    'value',
    '쓰던 본문'
  );
  expect(screen.getByRole('combobox', { name: '문의 사유' })).toHaveProperty(
    'value',
    ''
  );
  fireEvent.click(screen.getByRole('button', { name: '같은 접수 다시 확인' }));
  await waitFor(() => expect(mockMutate).toHaveBeenCalledTimes(1));
  expect(mockMutate.mock.calls[0][0]).toMatchObject({
    intakeId: '11111111-1111-4111-8111-111111111111',
    subject: '쓰던 제목',
    description: '쓰던 본문',
    contactReason: 'future_reason',
  });
});

it('소진한 접수 요청은 저장 뒤 폼을 다시 열어도 새 초안을 만들지 않는다', async () => {
  mockMutate.mockResolvedValue({
    intakeId: 'intake-1',
    caseId: 'intake-1',
    linkId: 'link-1',
    result: 'created',
  });

  function Harness() {
    const [request, setRequest] = useState<typeof intakeRequest | undefined>(
      intakeRequest
    );
    const [open, setOpen] = useState(true);

    return (
      <>
        <button type="button" onClick={() => setOpen((value) => !value)}>
          폼 다시 열기
        </button>
        {open && (
          <CsIntakeForm
            orderId="order-a"
            intakeRequest={request}
            onIntakeRequestHandled={(id) => {
              setRequest((current) =>
                current?.id === id ? undefined : current
              );
            }}
            onSaved={saved}
            onCheckLinked={checkLinked}
            onSelectLinked={selected}
          />
        )}
      </>
    );
  }

  render(<Harness />);
  expect(
    await screen.findByRole('textbox', { name: '상담 제목' })
  ).toHaveProperty('value', '발송 보류 · 주문 수정');
  fireEvent.click(screen.getByRole('radio', { name: '처리 중' }));
  fireEvent.click(screen.getByRole('button', { name: 'CS 건 저장' }));
  await screen.findByText('CS 건을 저장하고 주문에 연결했습니다.');

  fireEvent.click(screen.getByRole('button', { name: '폼 다시 열기' }));
  fireEvent.click(screen.getByRole('button', { name: '폼 다시 열기' }));

  expect(screen.queryByRole('textbox', { name: '상담 제목' })).toBeNull();
  expect(screen.getByRole('button', { name: '새 CS 건 접수' })).toBeTruthy();
  expect(mockMutate).toHaveBeenCalledTimes(1);
});

it.each([false, true])(
  '쓰던 초안의 결과 불명=%s 에서 보류 접수 요청은 제목·내용·ID를 보존한다',
  async (outcomeUnknown) => {
    window.sessionStorage.setItem(
      'cs-intake:user-a:order-a',
      JSON.stringify({
        userId: 'user-a',
        orderId: 'order-a',
        intakeId: '11111111-1111-4111-8111-111111111111',
        subject: '쓰던 제목',
        description: '쓰던 내용',
        initialStatus: 'open',
        priority: 'normal',
        createdAt: Date.now(),
        outcomeUnknown,
      })
    );
    const view = render(
      <CsIntakeForm
        orderId="order-a"
        onSaved={saved}
        onCheckLinked={checkLinked}
        onSelectLinked={selected}
      />
    );

    view.rerender(intakeView());
    expect(
      await screen.findByRole('textbox', { name: '상담 제목' })
    ).toHaveProperty('value', '쓰던 제목');
    expect(screen.getByRole('textbox', { name: '처리 내용' })).toHaveProperty(
      'value',
      '쓰던 내용'
    );
    expect(
      JSON.parse(window.sessionStorage.getItem('cs-intake:user-a:order-a')!)
        .intakeId
    ).toBe('11111111-1111-4111-8111-111111111111');
    expect(mockMutate).not.toHaveBeenCalled();
  }
);

it('상담 쓰기 권한이 없으면 접수 대신 필요한 권한을 안내한다', () => {
  mockCanWrite = false;
  mount();

  expect(screen.getByRole('region', { name: '주문 상담 접수' })).toBeTruthy();
  expect(screen.getByText(/CS 작성 권한이 필요합니다/)).toBeTruthy();
  expect(screen.queryByRole('textbox', { name: '상담 제목' })).toBeNull();
});

it('글을 쓰다가 상담 쓰기 권한이 사라지면 입력과 안내를 남긴다', () => {
  const view = mount();
  fireEvent.click(screen.getByRole('button', { name: '새 CS 건 접수' }));
  fill();
  const subject = screen.getByRole('textbox', { name: '상담 제목' });
  fireEvent.change(subject, { target: { value: '쓰던 문의' } });

  mockCanWrite = false;
  view.rerender(
    <CsIntakeForm
      orderId="order-a"
      onSaved={saved}
      onCheckLinked={checkLinked}
      onSelectLinked={selected}
    />
  );

  expect(screen.getByRole('region', { name: '주문 상담 접수' })).toBeTruthy();
  expect(screen.getByRole('textbox', { name: '상담 제목' })).toHaveProperty(
    'value',
    '쓰던 문의'
  );
  expect(
    screen.getByText(/상담 쓰기와 주문 읽기 권한이 모두 있어야/)
  ).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'CS 건 저장' })).toBeNull();
});

it('처리 상태를 고르기 전 저장 단추는 꺼진 모양이다', () => {
  mount();
  fireEvent.click(screen.getByRole('button', { name: '새 CS 건 접수' }));

  const button = screen.getByRole('button', { name: 'CS 건 저장' });
  expect(button).toHaveProperty('disabled', true);
  expect(button.className).toContain('disabled:bg-gray-100');
});

it('새 접수는 제목과 처리 상태가 있어도 문의 사유를 고르기 전에는 보내지 않는다', () => {
  mount();
  fireEvent.click(screen.getByRole('button', { name: '새 CS 건 접수' }));
  fireEvent.change(screen.getByRole('textbox', { name: '상담 제목' }), {
    target: { value: '합성 상담' },
  });
  fireEvent.click(screen.getByRole('radio', { name: '처리 중' }));

  const saveButton = screen.getByRole('button', { name: 'CS 건 저장' });
  expect(saveButton).toHaveProperty('disabled', true);
  fireEvent.click(saveButton);
  expect(mockMutate).not.toHaveBeenCalled();
});

it('결과 불명에서 새로고침해도 잠긴 이유를 보여 준다', async () => {
  mockMutate.mockRejectedValueOnce(new Error('timeout'));
  const view = mount();
  fireEvent.click(screen.getByRole('button', { name: '새 CS 건 접수' }));
  fill();
  fireEvent.click(screen.getByRole('button', { name: 'CS 건 저장' }));
  await screen.findByText(/저장 여부를 확인할 수 없습니다/);

  view.unmount();
  mount();

  expect(await screen.findByText(/입력이 잠겼습니다/)).toBeTruthy();
  expect(screen.getByRole('textbox', { name: '상담 제목' })).toHaveProperty(
    'disabled',
    true
  );
});

it('결과 불명 뒤 새 접수는 제목·내용·중요를 남기고 ID와 처리 상태만 다시 정한다', async () => {
  mockCanRead = true;
  mockMutate.mockRejectedValueOnce(new Error('timeout'));
  const view = mount();
  fireEvent.click(screen.getByRole('button', { name: '새 CS 건 접수' }));
  fill();
  fireEvent.change(screen.getByRole('textbox', { name: '처리 내용' }), {
    target: { value: '처리 메모' },
  });
  fireEvent.click(screen.getByRole('checkbox', { name: '중요' }));
  fireEvent.click(screen.getByRole('button', { name: 'CS 건 저장' }));
  await screen.findByText(/저장 여부를 확인할 수 없습니다/);
  const previousId = mockMutate.mock.calls[0][0].intakeId;
  checkLinked.mockResolvedValue([]);
  fireEvent.click(
    screen.getByRole('button', { name: '현재 주문의 연결 CS 건 확인' })
  );
  fireEvent.click(await screen.findByRole('button', { name: '새 접수 시작' }));

  expect(screen.getByRole('textbox', { name: '상담 제목' })).toHaveProperty(
    'value',
    '문의'
  );
  expect(screen.getByRole('textbox', { name: '처리 내용' })).toHaveProperty(
    'value',
    '처리 메모'
  );
  expect(screen.getByRole('checkbox', { name: '중요' })).toHaveProperty(
    'checked',
    true
  );
  expect(screen.getByRole('radio', { name: '처리 중' })).toHaveProperty(
    'checked',
    false
  );
  expect(screen.getByRole('button', { name: 'CS 건 저장' })).toHaveProperty(
    'disabled',
    true
  );
  expect(
    JSON.parse(window.sessionStorage.getItem('cs-intake:user-a:order-a')!)
      .intakeId
  ).not.toBe(previousId);
  view.unmount();
});

it('상태 선택 전에는 저장을 막고 중요 여부를 본문에 넣는다', async () => {
  mockMutate.mockResolvedValue({
    intakeId: 'intake-1',
    caseId: 'intake-1',
    linkId: 'link-1',
    result: 'created',
  });
  mount();
  fireEvent.click(screen.getByRole('button', { name: '새 CS 건 접수' }));

  expect(screen.getByRole('button', { name: 'CS 건 저장' })).toHaveProperty(
    'disabled',
    true
  );
  expect(
    screen.getByText('처리 상태를 선택해야 저장할 수 있습니다.')
  ).toBeTruthy();

  fill();
  fireEvent.click(screen.getByRole('checkbox', { name: '중요' }));
  fireEvent.click(screen.getByRole('button', { name: 'CS 건 저장' }));

  await waitFor(() => expect(mockMutate).toHaveBeenCalledTimes(1));
  expect(mockMutate.mock.calls[0][0]).toMatchObject({
    subject: '문의',
    initialStatus: 'open',
    priority: 'high',
    salesOrderId: 'order-a',
    contactReason: 'shipping',
  });
  expect(
    await screen.findByText('CS 건을 저장하고 주문에 연결했습니다.')
  ).toBeTruthy();
  expect(screen.getByText(/담당자가 확인할 수 있습니다/)).toBeTruthy();
});

it('응답 유실 뒤 본문을 잠그고 같은 ID와 본문으로 재확인한다', async () => {
  mockMutate.mockRejectedValueOnce(new Error('timeout')).mockResolvedValueOnce({
    intakeId: 'intake-1',
    caseId: 'intake-1',
    linkId: 'link-1',
    result: 'already_saved',
  });
  mount();
  fireEvent.click(screen.getByRole('button', { name: '새 CS 건 접수' }));
  fill();
  fireEvent.click(screen.getByRole('button', { name: 'CS 건 저장' }));

  expect(
    await screen.findByText(/저장 여부를 확인할 수 없습니다/)
  ).toBeTruthy();
  expect(screen.getByRole('textbox', { name: '상담 제목' })).toHaveProperty(
    'disabled',
    true
  );
  const first = mockMutate.mock.calls[0][0];

  fireEvent.click(screen.getByRole('button', { name: '같은 접수 다시 확인' }));
  await waitFor(() => expect(mockMutate).toHaveBeenCalledTimes(2));
  expect(mockMutate.mock.calls[1][0]).toEqual(first);
  expect(await screen.findByText(/이미 저장된 CS 건입니다/)).toBeTruthy();
});

it.each([
  ['CS_INTAKE_BODY_MISMATCH', '다른 내용'],
  ['CS_INTAKE_ORDER_MISMATCH', '다른 주문'],
  ['CS_INTAKE_ACTOR_MISMATCH', '다른 담당자'],
])('409 %s는 입력을 보존하고 %s 안내를 표시한다', async (code, phrase) => {
  mockMutate.mockRejectedValue({ statusCode: 409, response: { code } });
  mount();
  fireEvent.click(screen.getByRole('button', { name: '새 CS 건 접수' }));
  fill();
  fireEvent.click(screen.getByRole('button', { name: 'CS 건 저장' }));

  expect(await screen.findByText(new RegExp(phrase))).toBeTruthy();
  expect(screen.getByRole('textbox', { name: '상담 제목' })).toHaveProperty(
    'value',
    '문의'
  );
  expect(screen.queryByRole('button', { name: '새 접수 시작' })).toBeNull();
});

it('결과 불명 뒤 409면 같은 ID 재확인 안내를 숨기고 충돌 안내만 남긴다', async () => {
  mockMutate.mockRejectedValueOnce(new Error('timeout')).mockRejectedValueOnce({
    statusCode: 409,
    response: { code: 'CS_INTAKE_BODY_MISMATCH' },
  });
  mount();
  fireEvent.click(screen.getByRole('button', { name: '새 CS 건 접수' }));
  fill();
  fireEvent.click(screen.getByRole('button', { name: 'CS 건 저장' }));

  fireEvent.click(
    await screen.findByRole('button', { name: '같은 접수 다시 확인' })
  );
  expect(
    await screen.findByText(/이 접수 ID에는 다른 내용이 저장돼 있습니다/)
  ).toBeTruthy();
  expect(screen.queryByText(/같은 접수 ID로 다시 확인해 주세요/)).toBeNull();
});

it('확실한 403 거절은 입력을 수정해 같은 ID로 다시 보낼 수 있다', async () => {
  mockMutate.mockRejectedValueOnce({ statusCode: 403 }).mockResolvedValueOnce({
    intakeId: 'intake-1',
    caseId: 'intake-1',
    linkId: 'link-1',
    result: 'created',
  });
  mount();
  fireEvent.click(screen.getByRole('button', { name: '새 CS 건 접수' }));
  fill();
  fireEvent.click(screen.getByRole('button', { name: 'CS 건 저장' }));

  expect(await screen.findByText(/권한이 없습니다/)).toBeTruthy();
  fireEvent.change(screen.getByRole('textbox', { name: '상담 제목' }), {
    target: { value: '수정' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'CS 건 저장' }));
  await waitFor(() => expect(mockMutate).toHaveBeenCalledTimes(2));
  expect(mockMutate.mock.calls[1][0].intakeId).toBe(
    mockMutate.mock.calls[0][0].intakeId
  );
});

it('확실한 403 거절 뒤 새로고침해도 본문은 편집 가능하다', async () => {
  mockMutate.mockRejectedValue({ statusCode: 403 });
  const view = mount();
  fireEvent.click(screen.getByRole('button', { name: '새 CS 건 접수' }));
  fill();
  fireEvent.click(screen.getByRole('button', { name: 'CS 건 저장' }));
  expect(await screen.findByText(/권한이 없습니다/)).toBeTruthy();

  view.unmount();
  mount();
  expect(screen.getByRole('textbox', { name: '상담 제목' })).toHaveProperty(
    'disabled',
    false
  );
});

it.each([400, 404])(
  '확실한 %s 거절은 본문을 잠그지 않는다',
  async (statusCode) => {
    mockMutate.mockRejectedValue({ statusCode });
    mount();
    fireEvent.click(screen.getByRole('button', { name: '새 CS 건 접수' }));
    fill();
    fireEvent.click(screen.getByRole('button', { name: 'CS 건 저장' }));

    expect(await screen.findByText(/접수를 저장하지 못했습니다/)).toBeTruthy();
    expect(screen.getByRole('textbox', { name: '상담 제목' })).toHaveProperty(
      'disabled',
      false
    );
    expect(screen.getByRole('button', { name: 'CS 건 저장' })).toHaveProperty(
      'disabled',
      false
    );
  }
);

it('저장 성공 뒤 목록 새로고침이 실패해도 접수 성공을 유지한다', async () => {
  saved.mockRejectedValue(new Error('timeline error'));
  mockMutate.mockImplementation(async (input) => ({
    intakeId: input.intakeId,
    caseId: input.intakeId,
    linkId: 'link-1',
    result: 'created',
  }));
  mount();
  fireEvent.click(screen.getByRole('button', { name: '새 CS 건 접수' }));
  fill();
  fireEvent.click(screen.getByRole('button', { name: 'CS 건 저장' }));

  expect(
    await screen.findByText(/CS 건을 저장하고 주문에 연결했습니다/)
  ).toBeTruthy();
  expect(screen.getByText(/연결 목록을 다시 불러와 주세요/)).toBeTruthy();
  expect(screen.queryByRole('textbox', { name: '상담 제목' })).toBeNull();
});

it('주문을 옮겼다가 돌아오면 원 주문의 본문만 다시 보인다', () => {
  const view = mount('order-a');
  fireEvent.click(screen.getByRole('button', { name: '새 CS 건 접수' }));
  fill();

  view.rerender(
    <CsIntakeForm
      orderId="order-b"
      onSaved={saved}
      onCheckLinked={checkLinked}
      onSelectLinked={selected}
    />
  );
  expect(screen.queryByRole('textbox', { name: '상담 제목' })).toBeNull();

  view.rerender(
    <CsIntakeForm
      orderId="order-a"
      onSaved={saved}
      onCheckLinked={checkLinked}
      onSelectLinked={selected}
    />
  );
  expect(screen.getByRole('textbox', { name: '상담 제목' })).toHaveProperty(
    'value',
    '  문의  '
  );
});

it('담당자가 바뀌면 앞사람 본문을 보여 주지 않는다', () => {
  const view = mount();
  fireEvent.click(screen.getByRole('button', { name: '새 CS 건 접수' }));
  fill();

  mockUserId = 'user-b';
  view.rerender(
    <CsIntakeForm
      orderId="order-a"
      onSaved={saved}
      onCheckLinked={checkLinked}
      onSelectLinked={selected}
    />
  );
  expect(screen.queryByRole('textbox', { name: '상담 제목' })).toBeNull();
});

it('응답 유실 뒤 새로고침해도 잠금과 같은 접수 ID를 보존한다', async () => {
  mockMutate.mockRejectedValueOnce(new Error('timeout')).mockResolvedValueOnce({
    intakeId: 'intake-1',
    caseId: 'intake-1',
    linkId: 'link-1',
    result: 'already_saved',
  });
  const view = mount();
  fireEvent.click(screen.getByRole('button', { name: '새 CS 건 접수' }));
  fill();
  fireEvent.click(screen.getByRole('button', { name: 'CS 건 저장' }));
  expect(
    await screen.findByText(/저장 여부를 확인할 수 없습니다/)
  ).toBeTruthy();
  const first = mockMutate.mock.calls[0][0];

  view.unmount();
  mount();
  expect(screen.getByRole('textbox', { name: '상담 제목' })).toHaveProperty(
    'disabled',
    true
  );
  fireEvent.click(screen.getByRole('button', { name: '같은 접수 다시 확인' }));
  await waitFor(() => expect(mockMutate).toHaveBeenCalledTimes(2));
  expect(mockMutate.mock.calls[1][0]).toEqual(first);
});

it('POST가 아직 진행 중일 때 새로고침해도 접수 본문이 잠긴다', () => {
  mockMutate.mockImplementation(() => new Promise(() => undefined));
  const view = mount();
  fireEvent.click(screen.getByRole('button', { name: '새 CS 건 접수' }));
  fill();
  fireEvent.click(screen.getByRole('button', { name: 'CS 건 저장' }));
  const firstId = mockMutate.mock.calls[0][0].intakeId;

  view.unmount();
  mount();
  expect(screen.getByRole('textbox', { name: '상담 제목' })).toHaveProperty(
    'disabled',
    true
  );
  expect(window.sessionStorage.getItem(`cs-intake:user-a:order-a`)).toContain(
    firstId
  );
});

it('결과 불명 재확인이 403이면 본문 잠금을 유지한다', async () => {
  mockMutate
    .mockRejectedValueOnce(new Error('timeout'))
    .mockRejectedValueOnce({ statusCode: 403 });
  mount();
  fireEvent.click(screen.getByRole('button', { name: '새 CS 건 접수' }));
  fill();
  fireEvent.click(screen.getByRole('button', { name: 'CS 건 저장' }));
  fireEvent.click(
    await screen.findByRole('button', { name: '같은 접수 다시 확인' })
  );

  expect(
    await screen.findByText(/저장 권한을 확인한 뒤 같은 접수 ID/)
  ).toBeTruthy();
  expect(mockMutate).toHaveBeenCalledTimes(2);
  expect(screen.getByRole('textbox', { name: '상담 제목' })).toHaveProperty(
    'disabled',
    true
  );
});

it('결과 불명에서 연결 건을 확인한 뒤 중복 경고와 새 접수 선택을 보인다', async () => {
  mockCanRead = true;
  checkLinked.mockResolvedValue([]);
  mockMutate.mockRejectedValue(new Error('timeout'));
  mount();
  fireEvent.click(screen.getByRole('button', { name: '새 CS 건 접수' }));
  fill();
  fireEvent.click(screen.getByRole('button', { name: 'CS 건 저장' }));
  fireEvent.click(
    await screen.findByRole('button', { name: '현재 주문의 연결 CS 건 확인' })
  );

  expect(
    await screen.findByRole('button', { name: '새 접수 시작' })
  ).toBeTruthy();
  expect(screen.getByText(/이미 저장됐다면 두 건이 됩니다/)).toBeTruthy();
});

it('결과 불명에서 방금 읽은 연결 목록에 같은 ID가 있으면 저장 완료로 끝낸다', async () => {
  mockCanRead = true;
  mockMutate.mockRejectedValue(new Error('timeout'));
  mount();
  fireEvent.click(screen.getByRole('button', { name: '새 CS 건 접수' }));
  fill();
  fireEvent.click(screen.getByRole('button', { name: 'CS 건 저장' }));
  await screen.findByText(/저장 여부를 확인할 수 없습니다/);
  const intakeId = mockMutate.mock.calls[0][0].intakeId;
  checkLinked.mockResolvedValue([intakeId]);

  fireEvent.click(
    screen.getByRole('button', { name: '현재 주문의 연결 CS 건 확인' })
  );

  expect(await screen.findByText(/이미 저장된 CS 건입니다/)).toBeTruthy();
  expect(screen.queryByRole('button', { name: '새 접수 시작' })).toBeNull();
  expect(selected).toHaveBeenCalledWith(intakeId);
  expect(window.sessionStorage.getItem('cs-intake:user-a:order-a')).toBeNull();
});

it('409에서는 연결 목록에 같은 ID가 있어도 기존 거절을 유지한다', async () => {
  mockCanRead = true;
  mockMutate.mockRejectedValue({
    statusCode: 409,
    response: { code: 'CS_INTAKE_BODY_MISMATCH' },
  });
  mount();
  fireEvent.click(screen.getByRole('button', { name: '새 CS 건 접수' }));
  fill();
  fireEvent.click(screen.getByRole('button', { name: 'CS 건 저장' }));
  await screen.findByText(/다른 내용이 저장돼 있습니다/);
  const intakeId = mockMutate.mock.calls[0][0].intakeId;
  checkLinked.mockResolvedValue([intakeId]);

  fireEvent.click(
    screen.getByRole('button', { name: '현재 주문의 연결 CS 건 확인' })
  );

  expect(
    await screen.findByRole('button', { name: '새 접수 시작' })
  ).toBeTruthy();
  expect(screen.queryByText(/이미 저장된 CS 건입니다/)).toBeNull();
  expect(selected).not.toHaveBeenCalled();
});

it('CS 건 읽기 권한이 없으면 결과 불명에서 담당자에게 넘기도록 안내한다', async () => {
  mockMutate.mockRejectedValue(new Error('timeout'));
  mount();
  fireEvent.click(screen.getByRole('button', { name: '새 CS 건 접수' }));
  fill();
  fireEvent.click(screen.getByRole('button', { name: 'CS 건 저장' }));

  expect(
    await screen.findByText(/저장 여부를 확인할 수 없습니다/)
  ).toBeTruthy();
  expect(
    screen.queryByRole('button', { name: '현재 주문의 연결 CS 건 확인' })
  ).toBeNull();
  expect(screen.getByText(/담당자가 확인할 수 있습니다/)).toBeTruthy();
  expect(screen.getByText(/접수 ID:/)).toBeTruthy();
});

it('연속 저장 클릭은 POST 한 번만 보내고 새 접수는 새 ID를 발급한다', async () => {
  let resolveFirst: (value: unknown) => void = () => undefined;
  mockMutate.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        resolveFirst = resolve;
      })
  );
  mount();
  fireEvent.click(screen.getByRole('button', { name: '새 CS 건 접수' }));
  fill();

  const button = screen.getByRole('button', { name: 'CS 건 저장' });
  fireEvent.click(button);
  fireEvent.click(button);
  expect(mockMutate).toHaveBeenCalledTimes(1);
  expect(screen.getByRole('textbox', { name: '상담 제목' })).toHaveProperty(
    'disabled',
    true
  );
  const firstId = mockMutate.mock.calls[0][0].intakeId;

  resolveFirst({
    intakeId: firstId,
    caseId: firstId,
    linkId: 'link-1',
    result: 'created',
  });
  expect(
    await screen.findByText('CS 건을 저장하고 주문에 연결했습니다.')
  ).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: '새 CS 건 접수' }));
  fill();
  mockMutate.mockResolvedValueOnce({
    intakeId: 'other',
    caseId: 'other',
    linkId: 'link-2',
    result: 'created',
  });
  fireEvent.click(screen.getByRole('button', { name: 'CS 건 저장' }));
  await waitFor(() => expect(mockMutate).toHaveBeenCalledTimes(2));
  expect(mockMutate.mock.calls[1][0].intakeId).not.toBe(firstId);
});
