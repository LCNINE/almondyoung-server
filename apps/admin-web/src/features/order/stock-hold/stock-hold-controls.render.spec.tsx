/** @jest-environment jsdom */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { StockHoldControls } from './stock-hold-controls';

const mutate = jest.fn();
let allowed = true;
let keys = 0;

jest.mock('@/lib/services/orders/mutations', () => ({
  useCancelStockHold: () => ({ mutateAsync: mutate, isPending: false }),
}));
jest.mock('@/components/auth/can', () => ({
  Can: ({ children }: { children: React.ReactNode }) =>
    allowed ? children : null,
}));

Element.prototype.hasPointerCapture = () => false;
Element.prototype.scrollIntoView = () => {};
Object.defineProperty(globalThis.crypto, 'randomUUID', {
  configurable: true,
  value: () => `key-${++keys}`,
});

const hold = {
  excluded: { reason: '재고 배정 제외', at: null },
  shipHold: {
    reason: '발송 대기',
    at: null,
    until: '2099-03-01T15:00:00.000Z',
  },
};

beforeEach(() => {
  mutate.mockReset();
  allowed = true;
  keys = 0;
});

it('권한이 없으면 상태와 사유만 보이고 해제 버튼은 숨긴다', () => {
  allowed = false;
  render(<StockHoldControls shipmentId="box" status="draft" hold={hold} />);

  expect(screen.getByText(/배정 제외 · 재고 배정 제외/)).toBeTruthy();
  expect(screen.getByText(/발송 보류 · 2099-03-01 해제/)).toBeTruthy();
  expect(screen.queryByRole('button', { name: /해제/ })).toBeNull();
});

it('빠른 중복 클릭은 한 번만 보내고, 실패 뒤 같은 사유는 같은 키로 재시도한다', async () => {
  let rejectFirst!: (error: Error) => void;
  mutate.mockImplementationOnce(
    () =>
      new Promise((_, reject) => {
        rejectFirst = reject;
      })
  );
  mutate.mockResolvedValueOnce(undefined);
  render(<StockHoldControls shipmentId="box" status="draft" hold={hold} />);

  fireEvent.click(screen.getByRole('button', { name: '배정 제외 해제' }));
  fireEvent.change(screen.getByRole('textbox', { name: '해제 사유' }), {
    target: { value: '확인 완료' },
  });
  const submit = screen.getByRole('button', { name: '해제' });
  fireEvent.click(submit);
  fireEvent.click(submit);

  expect(mutate).toHaveBeenCalledTimes(1);
  expect(mutate).toHaveBeenCalledWith({
    shipmentId: 'box',
    kind: 'allocation-exclude',
    reason: '확인 완료',
    idempotencyKey: 'key-1',
  });

  rejectFirst(new Error('응답 유실'));
  await screen.findByRole('button', { name: '같은 요청 다시 보내기' });
  fireEvent.click(
    screen.getByRole('button', { name: '같은 요청 다시 보내기' })
  );

  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(mutate).toHaveBeenCalledTimes(2);
  expect(mutate.mock.calls[1][0].idempotencyKey).toBe('key-1');
});

it('사유를 바꾸면 다음 시도에 새 키를 쓴다', async () => {
  mutate.mockRejectedValueOnce(new Error('응답 유실'));
  mutate.mockResolvedValueOnce(undefined);
  render(<StockHoldControls shipmentId="box" status="planned" hold={hold} />);

  expect(screen.queryByRole('button', { name: '배정 제외 해제' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: '발송 보류 해제' }));
  const input = screen.getByRole('textbox', { name: '해제 사유' });
  fireEvent.change(input, { target: { value: '첫 사유' } });
  fireEvent.click(screen.getByRole('button', { name: '해제' }));
  await screen.findByRole('button', { name: '같은 요청 다시 보내기' });

  fireEvent.change(input, { target: { value: '새 사유' } });
  fireEvent.click(screen.getByRole('button', { name: '해제' }));

  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(mutate.mock.calls.map(([request]) => request.idempotencyKey)).toEqual([
    'key-1',
    'key-2',
  ]);
});
