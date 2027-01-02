/** @jest-environment jsdom */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { toast } from 'sonner';
import { useShipHold } from '@/lib/services/orders/mutations';
import { useCreateCsIntake } from '@/lib/services/cs-intakes/mutations';
import { readCsShipHoldScope } from './cs-ship-hold-scope';
import { CsShipHoldDialog } from './cs-ship-hold-dialog';

jest.mock('@/lib/services/orders/mutations', () => ({
  useShipHold: jest.fn(),
}));
jest.mock('@/lib/services/cs-intakes/mutations', () => ({
  useCreateCsIntake: jest.fn(),
}));
jest.mock('./cs-ship-hold-scope', () => ({
  readCsShipHoldScope: jest.fn(),
}));
jest.mock('sonner', () => ({ toast: { error: jest.fn() } }));

const mutateAsync = jest.fn();
const scope = readCsShipHoldScope as jest.Mock;
const holdHook = useShipHold as unknown as jest.Mock;
let mockCanRunAllowed = true;
let mockCanCreateIntake = true;
jest.mock('@/hooks/use-permission', () => ({
  useCanRun: (run: unknown) => ({
    status: 'ready',
    allowed:
      run === useCreateCsIntake ? mockCanCreateIntake : mockCanRunAllowed,
  }),
}));
const baseScope = {
  fulfillmentOrderCount: 2,
  boxCount: 3,
  otherOrderNos: ['AY-2'],
  activeHoldCount: 0,
  holds: [
    { id: 'fo-1', holdUntil: null },
    { id: 'fo-2', holdUntil: null },
  ],
  hasUnshipped: true,
  hasProgressed: false,
  allDraft: true,
  blockReason: null,
};

beforeEach(() => {
  Object.defineProperty(globalThis.crypto, 'randomUUID', {
    configurable: true,
    value: () => 'fixed-hold-key',
  });
  mutateAsync.mockReset();
  scope.mockReset().mockResolvedValue(baseScope);
  holdHook.mockReset().mockReturnValue({ mutateAsync });
  jest.mocked(toast.error).mockClear();
  mockCanRunAllowed = true;
  mockCanCreateIntake = true;
});

it('보류 성공 뒤에만 현재 주문의 접수 단추를 보이고 정해진 사유만 전달한다', async () => {
  mutateAsync.mockResolvedValue({ shipmentId: 'box-1', holdUntil: null });
  const onClose = jest.fn();
  const onStartIntake = jest.fn();
  render(
    <CsShipHoldDialog
      shipmentId="box-1"
      orderId="so-1"
      onClose={onClose}
      onDone={jest.fn()}
      onStartIntake={onStartIntake}
    />
  );

  await screen.findByText(/출고주문 2개/);
  expect(screen.queryByRole('button', { name: 'CS 건도 접수' })).toBeNull();
  fireEvent.change(screen.getByLabelText('보류 사유'), {
    target: { value: 'order_edit' },
  });
  fireEvent.change(screen.getByLabelText('메모'), {
    target: { value: '고객이 쓴 내용' },
  });
  fireEvent.click(screen.getByRole('button', { name: '보류하기' }));

  const button = await screen.findByRole('button', { name: 'CS 건도 접수' });
  expect(screen.getByText(/다른 주문에는 기록되지 않아요/)).toBeTruthy();
  expect(onStartIntake).not.toHaveBeenCalled();
  fireEvent.click(button);
  expect(onClose).toHaveBeenCalledTimes(1);
  await waitFor(() => expect(onStartIntake).toHaveBeenCalledWith('order_edit'));
});

it('실제 보류 창을 닫은 뒤 접수 칸에 초점이 남는다', async () => {
  mutateAsync.mockResolvedValue({ shipmentId: 'box-1', holdUntil: null });

  function Harness() {
    const [open, setOpen] = useState(false);

    return (
      <>
        <button type="button" onClick={() => setOpen(true)}>
          보류 창 열기
        </button>
        {open && (
          <CsShipHoldDialog
            shipmentId="box-1"
            orderId="so-1"
            onClose={() => setOpen(false)}
            onDone={jest.fn()}
            onStartIntake={() =>
              document.getElementById('intake-target')?.focus()
            }
          />
        )}
        <section id="intake-target" aria-label="주문 상담 접수" tabIndex={-1} />
      </>
    );
  }

  render(<Harness />);
  const opener = screen.getByRole('button', { name: '보류 창 열기' });
  opener.focus();
  fireEvent.click(opener);
  await screen.findByText(/출고주문 2개/);
  fireEvent.click(screen.getByRole('button', { name: '보류하기' }));
  fireEvent.click(await screen.findByRole('button', { name: 'CS 건도 접수' }));

  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  await waitFor(() =>
    expect(document.activeElement).toBe(
      screen.getByRole('region', { name: '주문 상담 접수' })
    )
  );
});

it('접수 권한이 없거나 풀기 성공·보류 거절·결과 불명이면 접수 단추가 없다', async () => {
  const onStartIntake = jest.fn();
  const onReadinessChanged = jest.fn();
  mutateAsync.mockResolvedValueOnce({ shipmentId: 'box-1', holdUntil: null });
  mockCanCreateIntake = false;
  const denied = render(
    <CsShipHoldDialog
      shipmentId="box-1"
      orderId="so-1"
      onClose={jest.fn()}
      onDone={jest.fn()}
      onReadinessChanged={onReadinessChanged}
      onStartIntake={onStartIntake}
    />
  );
  await screen.findByText(/출고주문 2개/);
  fireEvent.click(screen.getByRole('button', { name: '보류하기' }));
  await screen.findByText('보류했어요.');
  expect(onReadinessChanged).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole('button', { name: 'CS 건도 접수' })).toBeNull();
  expect(screen.queryByText(/다른 주문에는 기록되지 않아요/)).toBeNull();
  denied.unmount();

  mockCanCreateIntake = true;
  scope
    .mockResolvedValueOnce({ ...baseScope, activeHoldCount: 1 })
    .mockResolvedValueOnce({ ...baseScope, activeHoldCount: 1 });
  mutateAsync.mockResolvedValueOnce({ shipmentId: 'box-1', holdUntil: null });
  const released = render(
    <CsShipHoldDialog
      shipmentId="box-1"
      orderId="so-1"
      onClose={jest.fn()}
      onDone={jest.fn()}
      onReadinessChanged={onReadinessChanged}
      onStartIntake={onStartIntake}
    />
  );
  await screen.findByRole('button', { name: '보류 풀기' });
  fireEvent.click(screen.getByRole('button', { name: '보류 풀기' }));
  await screen.findByText('보류를 풀었어요.');
  expect(onReadinessChanged).toHaveBeenCalledTimes(2);
  expect(screen.queryByRole('button', { name: 'CS 건도 접수' })).toBeNull();
  released.unmount();

  mutateAsync.mockRejectedValueOnce({ statusCode: 409, message: '거절' });
  const refused = render(
    <CsShipHoldDialog
      shipmentId="box-1"
      orderId="so-1"
      onClose={jest.fn()}
      onDone={jest.fn()}
      onReadinessChanged={onReadinessChanged}
      onStartIntake={onStartIntake}
    />
  );
  await screen.findByRole('button', { name: '보류하기' });
  fireEvent.click(screen.getByRole('button', { name: '보류하기' }));
  await waitFor(() => expect(mutateAsync).toHaveBeenCalledTimes(3));
  await waitFor(() => expect(onReadinessChanged).toHaveBeenCalledTimes(3));
  expect(screen.queryByRole('button', { name: 'CS 건도 접수' })).toBeNull();
  refused.unmount();

  mutateAsync.mockRejectedValueOnce(new Error('network'));
  render(
    <CsShipHoldDialog
      shipmentId="box-1"
      orderId="so-1"
      onClose={jest.fn()}
      onDone={jest.fn()}
      onStartIntake={onStartIntake}
    />
  );
  await screen.findByRole('button', { name: '보류하기' });
  fireEvent.click(screen.getByRole('button', { name: '보류하기' }));
  await screen.findByText(/결과를 확인할 수 없어요/);
  expect(screen.queryByRole('button', { name: 'CS 건도 접수' })).toBeNull();
  expect(onStartIntake).not.toHaveBeenCalled();
});

it('권한이 없으면 새 보류는 막고 이유를 보인다', async () => {
  mockCanRunAllowed = false;
  render(view());

  expect(
    await screen.findByText('발송 보류를 변경할 권한이 없습니다.')
  ).toBeTruthy();
  expect(screen.getByRole('button', { name: '보류하기' })).toHaveProperty(
    'disabled',
    true
  );
  fireEvent.click(screen.getByRole('button', { name: '보류하기' }));
  expect(mutateAsync).not.toHaveBeenCalled();
});

const view = (onDone = jest.fn()) => (
  <CsShipHoldDialog
    shipmentId="box-1"
    orderId="so-1"
    onClose={jest.fn()}
    onDone={onDone}
  />
);

it('보류 요청이 전송 중인 동안 부모에게 끝나지 않았다고 알린다', async () => {
  let finishHold:
    | ((value: { shipmentId: string; holdUntil: null }) => void)
    | undefined;
  mutateAsync.mockReturnValueOnce(
    new Promise((resolve) => {
      finishHold = resolve;
    })
  );
  const onUnsettledChange = jest.fn();
  render(
    <CsShipHoldDialog
      shipmentId="box-1"
      orderId="so-1"
      onClose={jest.fn()}
      onDone={jest.fn()}
      onUnsettledChange={onUnsettledChange}
    />
  );

  await screen.findByText(/출고주문 2개/);
  fireEvent.click(screen.getByRole('button', { name: '보류하기' }));
  await waitFor(() => expect(onUnsettledChange).toHaveBeenLastCalledWith(true));

  finishHold?.({ shipmentId: 'box-1', holdUntil: null });
  await waitFor(() =>
    expect(onUnsettledChange).toHaveBeenLastCalledWith(false)
  );
});

it('열 때만 범위를 읽고 다른 주문까지 닿는 수와 주문번호를 확인시킨다', async () => {
  render(view());

  expect(await screen.findByText(/출고주문 2개/)).toBeTruthy();
  expect(screen.getByText(/상자 3개/)).toBeTruthy();
  expect(screen.getByText(/AY-2/)).toBeTruthy();
  expect(scope).toHaveBeenCalledTimes(1);
  expect(scope).toHaveBeenCalledWith('box-1', 'so-1');
  expect(mutateAsync).not.toHaveBeenCalled();
});

it('보류 날짜는 0시부터 다시 출고 준비에 표시됨을 알리고 주문 수정 사유를 보낸다', async () => {
  mutateAsync.mockResolvedValue({
    shipmentId: 'box-1',
    holdUntil: '2099-03-01T00:00:00Z',
  });
  render(view());

  await screen.findByText(/출고주문 2개/);
  fireEvent.change(screen.getByLabelText('보류 종류'), {
    target: { value: 'date' },
  });
  fireEvent.change(screen.getByLabelText('해제 예정일'), {
    target: { value: '2099-03-01' },
  });
  fireEvent.change(screen.getByLabelText('보류 사유'), {
    target: { value: 'order_edit' },
  });
  expect(screen.getByText(/0시부터 다시 출고 준비에 표시됩니다/)).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: '보류하기' }));

  await waitFor(() => expect(mutateAsync).toHaveBeenCalledTimes(1));
  expect(mutateAsync.mock.calls[0][0]).toMatchObject({
    shipmentId: 'box-1',
    release: false,
    until: '2099-03-01',
    reason: expect.stringContaining('주문 수정'),
    idempotencyKey: expect.any(String),
  });
});

it('응답 유실 뒤 같은 키와 본문으로 보류 결과를 확인한다', async () => {
  mutateAsync
    .mockRejectedValueOnce(new Error('network'))
    .mockResolvedValueOnce({
      shipmentId: 'box-1',
      holdUntil: '2099-03-01T00:00:00Z',
    });
  const done = jest.fn();
  const onUnsettledChange = jest.fn();
  const dialog = (currentOrder: string) => (
    <>
      <p>현재 주문 {currentOrder}</p>
      <CsShipHoldDialog
        shipmentId="box-1"
        orderId="so-1"
        orderNo="AY-1"
        onClose={jest.fn()}
        onDone={done}
        onUnsettledChange={onUnsettledChange}
      />
    </>
  );
  const { rerender } = render(dialog('so-1'));

  await screen.findByText(/출고주문 2개/);
  expect(screen.getByText(/주문 AY-1/)).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: '보류하기' }));
  expect(await screen.findByText(/결과를 확인할 수 없어요/)).toBeTruthy();
  expect(onUnsettledChange).toHaveBeenLastCalledWith(true);
  expect(screen.queryByRole('button', { name: '보류하기' })).toBeNull();
  rerender(dialog('so-2'));
  expect(screen.getByText('현재 주문 so-2')).toBeTruthy();
  expect(screen.getByText(/주문 AY-1/)).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: '같은 요청 확인' }));

  await waitFor(() => expect(done).toHaveBeenCalledTimes(1));
  expect(onUnsettledChange).toHaveBeenLastCalledWith(false);
  expect(mutateAsync).toHaveBeenCalledTimes(2);
  expect(mutateAsync.mock.calls[1][0]).toEqual(mutateAsync.mock.calls[0][0]);
});

it('결과 불명 뒤 권한이 사라져도 같은 요청 확인과 닫기는 가능하다', async () => {
  mutateAsync
    .mockRejectedValueOnce(new Error('network'))
    .mockResolvedValueOnce({
      shipmentId: 'box-1',
      holdUntil: null,
    });
  const close = jest.fn();
  const dialog = (
    <CsShipHoldDialog
      shipmentId="box-1"
      orderId="so-1"
      onClose={close}
      onDone={jest.fn()}
    />
  );
  const rendered = render(dialog);

  await screen.findByText(/출고주문 2개/);
  fireEvent.click(screen.getByRole('button', { name: '보류하기' }));
  await screen.findByText(/결과를 확인할 수 없어요/);
  mockCanRunAllowed = false;
  rendered.rerender(dialog);

  fireEvent.click(screen.getByRole('button', { name: '같은 요청 확인' }));
  await waitFor(() => expect(mutateAsync).toHaveBeenCalledTimes(2));
  fireEvent.click(screen.getByRole('button', { name: '닫기' }));
  expect(close).toHaveBeenCalledTimes(1);
});

it('전부 출고됐으면 해제 단추를 숨기고, 섞인 범위의 해제 재확인은 같은 키를 쓴다', async () => {
  scope.mockResolvedValueOnce({
    ...baseScope,
    activeHoldCount: 1,
    hasUnshipped: false,
    hasProgressed: true,
  });
  const { unmount } = render(view());

  expect(await screen.findByText(/아직 안 나간 상자가 없어/)).toBeTruthy();
  expect(screen.queryByRole('button', { name: '보류 풀기' })).toBeNull();
  expect(mutateAsync).not.toHaveBeenCalled();
  unmount();

  scope.mockResolvedValueOnce({
    ...baseScope,
    activeHoldCount: 1,
    hasProgressed: true,
  });
  mutateAsync
    .mockRejectedValueOnce(new Error('network'))
    .mockResolvedValueOnce({ shipmentId: 'box-1', holdUntil: null });
  render(view());

  await screen.findByText(/일부 출고주문의 보류도 함께 풀립니다/);
  expect(screen.queryByLabelText('보류 사유')).toBeNull();
  expect(screen.getByLabelText('메모')).toBeTruthy();
  expect(
    screen.getByText(/이미 진행 중이거나 나간 상자에는 영향이 없습니다/)
  ).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: '보류 풀기' }));
  await screen.findByText(/결과를 확인할 수 없어요/);
  fireEvent.click(screen.getByRole('button', { name: '같은 요청 확인' }));

  await waitFor(() => expect(mutateAsync).toHaveBeenCalledTimes(2));
  expect(mutateAsync.mock.calls[1][0]).toEqual(mutateAsync.mock.calls[0][0]);
  expect(scope).toHaveBeenCalledTimes(3);
});

it.each([
  ['supplier', '공급처 상자'],
  ['in_progress', '진행 중'],
] as const)(
  '%s 상태는 누르기 전에 구별해 안내한다',
  async (blockReason, message) => {
    scope.mockResolvedValueOnce({ ...baseScope, allDraft: false, blockReason });
    render(view());

    expect(await screen.findByText(new RegExp(message))).toBeTruthy();
    expect(screen.queryByRole('button', { name: '보류하기' })).toBeNull();
  }
);

it('응답을 알 수 없어 닫을 때 상자 목록을 다시 읽고 같은 요청 재확인 안내를 보여 준다', async () => {
  mutateAsync.mockRejectedValueOnce(new Error('network'));
  const onClose = jest.fn();
  const onDone = jest.fn().mockResolvedValue(undefined);
  render(
    <CsShipHoldDialog
      shipmentId="box-1"
      orderId="so-1"
      onClose={onClose}
      onDone={onDone}
    />
  );

  await screen.findByText(/출고주문 2개/);
  fireEvent.click(screen.getByRole('button', { name: '보류하기' }));
  expect(await screen.findByText(/닫아도 됩니다/)).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: '닫기' }));
  await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  expect(onDone).toHaveBeenCalledTimes(1);
  expect(onClose.mock.invocationCallOrder[0]).toBeLessThan(
    onDone.mock.invocationCallOrder[0]
  );
});

it('결과 불명 뒤 목록 재조회가 실패해도 즉시 닫고 새로고침 알림을 띄운다', async () => {
  mutateAsync.mockRejectedValueOnce(new Error('network'));
  const onClose = jest.fn();
  const onDone = jest.fn().mockRejectedValue(new Error('list unavailable'));
  render(
    <CsShipHoldDialog
      shipmentId="box-1"
      orderId="so-1"
      onClose={onClose}
      onDone={onDone}
    />
  );

  await screen.findByText(/출고주문 2개/);
  fireEvent.click(screen.getByRole('button', { name: '보류하기' }));
  await screen.findByText(/결과를 확인할 수 없어요/);
  fireEvent.click(screen.getByRole('button', { name: '닫기' }));

  expect(onClose).toHaveBeenCalledTimes(1);
  await waitFor(() =>
    expect(toast.error).toHaveBeenCalledWith(
      '상자 목록을 다시 불러오지 못했어요. 목록을 새로고침해 주세요.'
    )
  );
});

it('결과 불명 뒤 목록 재조회가 끝나지 않아도 즉시 닫는다', async () => {
  mutateAsync.mockRejectedValueOnce(new Error('network'));
  const onClose = jest.fn();
  const onDone = jest.fn(() => new Promise<void>(() => {}));
  render(
    <CsShipHoldDialog
      shipmentId="box-1"
      orderId="so-1"
      onClose={onClose}
      onDone={onDone}
    />
  );

  await screen.findByText(/출고주문 2개/);
  fireEvent.click(screen.getByRole('button', { name: '보류하기' }));
  await screen.findByText(/결과를 확인할 수 없어요/);
  fireEvent.click(screen.getByRole('button', { name: '닫기' }));

  expect(onClose).toHaveBeenCalledTimes(1);
  await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
});

it('Core 거절 문구를 보여 주고 입력을 보존한다', async () => {
  mutateAsync.mockRejectedValueOnce({
    statusCode: 409,
    response: {
      code: 'STOCK_HOLD_BLOCKED',
      message: '셀메이트가 출고하는 상자는 처리할 수 없어요.',
    },
  });
  render(view());

  await screen.findByText(/출고주문 2개/);
  fireEvent.change(screen.getByLabelText('메모'), {
    target: { value: '고객 요청' },
  });
  fireEvent.click(screen.getByRole('button', { name: '보류하기' }));

  expect(
    await screen.findByText('셀메이트가 출고하는 상자는 처리할 수 없어요.')
  ).toBeTruthy();
  expect((screen.getByLabelText('메모') as HTMLInputElement).value).toBe(
    '고객 요청'
  );
});

it('다른 사람이 먼저 풀었으면 실패 대신 현재 상태를 다시 읽고 안내한다', async () => {
  const held = {
    ...baseScope,
    activeHoldCount: 1,
    holds: [
      { id: 'fo-1', holdUntil: '2099-03-01T15:00:00.000Z' },
      { id: 'fo-2', holdUntil: null },
    ],
  };
  scope
    .mockResolvedValueOnce(held)
    .mockResolvedValueOnce(held)
    .mockResolvedValueOnce(baseScope);
  mutateAsync.mockRejectedValue({
    statusCode: 409,
    message: 'Conflict',
    response: { code: 'SHIP_HOLD_NOT_SET' },
  });
  const done = jest.fn();
  render(view(done));

  await screen.findByText(/일부 출고주문의 보류도 함께 풀립니다/);
  fireEvent.click(screen.getByRole('button', { name: '보류 풀기' }));

  expect(await screen.findByText(/이미 풀린 보류입니다/)).toBeTruthy();
  expect(scope).toHaveBeenCalledTimes(3);
  await waitFor(() => expect(done).toHaveBeenCalledTimes(1));
});

it('거절 뒤 상자 목록 재조회 실패는 거절 이유와 새로고침 안내를 함께 보인다', async () => {
  mutateAsync.mockRejectedValue({
    statusCode: 409,
    response: { code: 'SHIP_HOLD_ALREADY_ACTIVE' },
  });
  const done = jest.fn().mockRejectedValue(new Error('list unavailable'));
  render(view(done));

  await screen.findByText(/출고주문 2개/);
  fireEvent.click(screen.getByRole('button', { name: '보류하기' }));

  expect(
    await screen.findByText(/이미 보류 중입니다.*목록을 새로고침해 주세요/)
  ).toBeTruthy();
  expect(done).toHaveBeenCalledTimes(1);
});

it('풀기 직전 보류 날짜가 바뀌면 명령을 보내지 않고 새 날짜를 보인다', async () => {
  scope
    .mockResolvedValueOnce({
      ...baseScope,
      fulfillmentOrderCount: 1,
      activeHoldCount: 1,
      holds: [{ id: 'fo-1', holdUntil: '2099-03-01T15:00:00.000Z' }],
    })
    .mockResolvedValueOnce({
      ...baseScope,
      fulfillmentOrderCount: 1,
      activeHoldCount: 1,
      holds: [{ id: 'fo-1', holdUntil: '2099-03-02T15:00:00.000Z' }],
    });
  render(view());

  expect(await screen.findByText(/2099-03-02 0시까지/)).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: '보류 풀기' }));

  expect(await screen.findByText(/보류가 바뀌었어요/)).toBeTruthy();
  expect(screen.getByText(/2099-03-03 0시까지/)).toBeTruthy();
  expect(mutateAsync).not.toHaveBeenCalled();
});

it('풀기 직전 보류가 같으면 명령을 한 번 보내고 읽기 실패면 보내지 않는다', async () => {
  const held = {
    ...baseScope,
    activeHoldCount: 1,
    holds: [
      { id: 'fo-1', holdUntil: '9999-12-31T15:00:00.000Z' },
      { id: 'fo-2', holdUntil: null },
    ],
  };
  scope.mockResolvedValue(held);
  mutateAsync.mockResolvedValue({ shipmentId: 'box-1', holdUntil: null });
  const first = render(view());

  expect(await screen.findByText(/출고주문마다 다름/)).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: '보류 풀기' }));
  await waitFor(() => expect(mutateAsync).toHaveBeenCalledTimes(1));
  expect(await screen.findByText('보류를 풀었어요.')).toBeTruthy();
  expect(screen.queryByText(/현재 보류:/)).toBeNull();
  expect(scope).toHaveBeenCalledTimes(2);
  first.unmount();

  scope
    .mockReset()
    .mockResolvedValueOnce(held)
    .mockRejectedValueOnce(new Error('offline'));
  mutateAsync.mockClear();
  render(view());
  await screen.findByText(/출고주문마다 다름/);
  fireEvent.click(screen.getByRole('button', { name: '보류 풀기' }));
  expect(
    await screen.findByText(/보류 범위를 다시 확인하지 못했어요/)
  ).toBeTruthy();
  expect(mutateAsync).not.toHaveBeenCalled();
});

it('계획 확정 거절 뒤 같은 문구를 두 번 보여 주지 않는다', async () => {
  scope.mockResolvedValueOnce(baseScope).mockResolvedValueOnce({
    ...baseScope,
    allDraft: false,
    blockReason: 'in_progress',
  });
  mutateAsync.mockRejectedValue({
    statusCode: 409,
    response: {
      code: 'STOCK_HOLD_BLOCKED',
      message: '이미 출고 준비가 진행 중인 상자가 있어요.',
    },
  });
  render(view());

  await screen.findByText(/출고주문 2개/);
  fireEvent.click(screen.getByRole('button', { name: '보류하기' }));
  await waitFor(() =>
    expect(
      screen.getAllByText('이미 출고 준비가 진행 중인 상자가 있어요.')
    ).toHaveLength(1)
  );
});
