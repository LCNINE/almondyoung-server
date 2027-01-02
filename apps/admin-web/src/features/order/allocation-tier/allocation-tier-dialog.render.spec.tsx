/**
 * @jest-environment jsdom
 */
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import type {
  AllocationTier,
  AllocationTierPreview,
} from '@/lib/types/dto/fulfillment';
import { AllocationTierDialog } from './allocation-tier-dialog';

const mockPreview = jest.fn();
const mockChange = jest.fn();
const mockToast = { success: jest.fn(), error: jest.fn() };

jest.mock('sonner', () => ({
  toast: {
    success: (text: string) => mockToast.success(text),
    error: (text: string) => mockToast.error(text),
  },
}));
jest.mock('@/lib/services/orders/queries', () => ({
  useAllocationTierPreview: (target: unknown) => mockPreview(target),
}));
jest.mock('@/lib/services/orders/mutations', () => ({
  useChangeAllocationTier: () => ({
    mutateAsync: mockChange,
    isPending: false,
  }),
}));

const refetch = jest.fn();

function preview(over: Partial<AllocationTierPreview> = {}) {
  mockPreview.mockReturnValue({
    data: {
      tier: 'priority',
      orderNos: ['A-1023'],
      token: 'token-1',
      from: 'normal',
      nothingToChange: false,
      gains: [
        {
          orderNo: 'A-1023',
          skuName: '블랙 네일팁 M',
          fromQty: 2,
          toQty: 5,
          readyBefore: false,
          readyAfter: true,
        },
      ],
      losses: [
        {
          orderNo: 'B-0991',
          skuName: '블랙 네일팁 M',
          fromQty: 3,
          toQty: 0,
          readyBefore: true,
          readyAfter: false,
        },
      ],
      unaffected: [{ orderNo: 'C-1002', reason: 'in_progress' }],
      blocked: null,
      ...over,
    },
    isPending: false,
    isFetching: false,
    isError: false,
    error: null,
    refetch,
  });
}

/** 관리자 API 클라이언트가 4xx 를 바꿔 던지는 모양 */
function rejection(status: number, code?: string) {
  return Object.assign(new Error('거절'), {
    statusCode: status,
    response: { code, message: '거절' },
  });
}

function open({
  tier = 'priority',
  orderText = 'A-1023',
  onUnsettledChange,
}: {
  tier?: AllocationTier;
  orderText?: string | null;
  onUnsettledChange?: (unsettled: boolean) => void;
} = {}) {
  const onClose = jest.fn();
  const dialog = () => (
    <AllocationTierDialog
      target={{ fulfillmentOrderId: 'fo-1', orderText, tier }}
      onClose={onClose}
      onUnsettledChange={onUnsettledChange}
    />
  );
  const { rerender } = render(dialog());
  // 미리보기를 새로 읽은 것처럼 다시 그린다
  reread = () => rerender(dialog());
  return onClose;
}
let reread = () => {};

const apply = () =>
  fireEvent.click(screen.getByRole('button', { name: '우선으로 바꾸기' }));
const chooseReason = () =>
  fireEvent.click(
    screen.getByRole('radio', { name: '다음 입고 때 먼저 보내기로 함' })
  );

let keys = 0;
Object.defineProperty(globalThis.crypto, 'randomUUID', {
  configurable: true,
  value: () => `key-${++keys}`,
});

beforeEach(() => {
  jest.clearAllMocks();
  preview();
});

it('target 이 없으면 아무것도 그리지 않는다', () => {
  render(<AllocationTierDialog target={null} onClose={jest.fn()} />);
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(mockPreview).not.toHaveBeenCalledWith(expect.anything());
});

it('순위 요청이 전송 중인 동안 부모에게 끝나지 않았다고 알린다', async () => {
  let finishChange:
    | ((value: {
        changeId: string;
        changedItems: number;
        gains: [];
        losses: [];
      }) => void)
    | undefined;
  mockChange.mockReturnValueOnce(
    new Promise((resolve) => {
      finishChange = resolve;
    })
  );
  const onUnsettledChange = jest.fn();
  const onClose = open({ onUnsettledChange });
  chooseReason();
  apply();

  await waitFor(() => expect(onUnsettledChange).toHaveBeenLastCalledWith(true));

  finishChange?.({ changeId: 'c', changedItems: 1, gains: [], losses: [] });
  await waitFor(() => expect(onClose).toHaveBeenCalledWith('completed'));
  await waitFor(() =>
    expect(onUnsettledChange).toHaveBeenLastCalledWith(false)
  );
});

it('열면 미리보기를 읽고 받는 줄·내주는 줄·영향 없는 줄을 보인다', () => {
  open();

  expect(mockPreview).toHaveBeenCalledWith({
    fulfillmentOrderId: 'fo-1',
    tier: 'priority',
  });
  const gains = screen.getByRole('list', { name: '재고를 받습니다' });
  expect(gains.textContent).toContain('블랙 네일팁 M');
  expect(gains.textContent).toContain('2개 → 5개');
  expect(gains.textContent).toContain('이 주문이 나갈 수 있게 됩니다');
  const losses = screen.getByRole('list', { name: '재고를 내줍니다' });
  expect(losses.textContent).toContain('주문 B-0991 · 블랙 네일팁 M');
  expect(losses.textContent).toContain('나갈 수 있음 → 못 나감');
  expect(screen.getByRole('list', { name: '영향 없음' }).textContent).toContain(
    '주문 C-1002 — 영향 없음 (작업 중)'
  );
});

it('사유 없이 누르면 보내지 않는다', () => {
  open();
  apply();

  expect(mockChange).not.toHaveBeenCalled();
  expect(screen.getByText('작업 사유를 골라 주세요.')).toBeTruthy();
});

it('적용하면 미리보기의 토큰과 Idempotency-Key 를 싣는다', async () => {
  mockChange.mockResolvedValue({
    changeId: 'c',
    changedItems: 1,
    gains: [],
    losses: [],
  });
  const onClose = open();
  chooseReason();
  apply();

  await waitFor(() => expect(onClose).toHaveBeenCalled());
  expect(mockChange).toHaveBeenCalledWith({
    data: {
      fulfillmentOrderId: 'fo-1',
      tier: 'priority',
      previewToken: 'token-1',
      reason: '다음 입고 때 먼저 보내기로 함',
      reasonCode: 'promised_next_arrival',
    },
    idempotencyKey: expect.stringMatching(/^key-/),
  });
  expect(mockToast.success).toHaveBeenCalledWith('순위를 우선으로 바꿨습니다');
});

it('ALLOCATION_TIER_PREVIEW_STALE 이면 다시 읽고 안내를 띄운다', async () => {
  mockChange.mockRejectedValue(rejection(409, 'ALLOCATION_TIER_PREVIEW_STALE'));
  const onClose = open();
  chooseReason();
  apply();

  expect(
    await screen.findByText('그 사이 재고가 바뀌었습니다. 다시 확인해 주세요')
  ).toBeTruthy();
  expect(refetch).toHaveBeenCalled();
  expect(onClose).not.toHaveBeenCalled();
});

it('STALE 뒤 새 미리보기로 다시 누르면 새 키로 보낸다', async () => {
  mockChange
    .mockRejectedValueOnce(rejection(409, 'ALLOCATION_TIER_PREVIEW_STALE'))
    .mockResolvedValueOnce({
      changeId: 'c',
      changedItems: 1,
      gains: [],
      losses: [],
    });
  const onClose = open();
  chooseReason();
  apply();
  await screen.findByText('그 사이 재고가 바뀌었습니다. 다시 확인해 주세요');

  preview({ token: 'token-2' });
  reread();
  apply();

  await waitFor(() => expect(onClose).toHaveBeenCalled());
  const [first, second] = mockChange.mock.calls.map((call) => call[0]);
  expect(second.data.previewToken).toBe('token-2');
  expect(second.idempotencyKey).not.toBe(first.idempotencyKey);
});

it('응답이 없으면 같은 키로 다시 보낼 수 있다', async () => {
  mockChange.mockRejectedValueOnce(new Error('network')).mockResolvedValueOnce({
    changeId: 'c',
    changedItems: 1,
    gains: [],
    losses: [],
  });
  const onClose = open();
  chooseReason();
  apply();

  fireEvent.click(
    await screen.findByRole('button', { name: '같은 요청 다시 보내기' })
  );
  await waitFor(() => expect(onClose).toHaveBeenCalled());
  expect(mockChange.mock.calls[1][0]).toEqual(mockChange.mock.calls[0][0]);
});

it('5xx 뒤 «같은 요청 다시 보내기» 는 같은 키·같은 본문으로 보낸다', async () => {
  mockChange.mockRejectedValueOnce(rejection(503)).mockResolvedValueOnce({
    changeId: 'c',
    changedItems: 1,
    gains: [],
    losses: [],
  });
  const onUnsettledChange = jest.fn();
  const onClose = open({ onUnsettledChange });
  chooseReason();
  apply();

  await screen.findByRole('button', { name: '같은 요청 다시 보내기' });
  expect(onUnsettledChange).toHaveBeenLastCalledWith(true);
  reread();
  fireEvent.click(
    screen.getByRole('button', { name: '같은 요청 다시 보내기' })
  );
  await waitFor(() => expect(onClose).toHaveBeenCalled());
  await waitFor(() =>
    expect(onUnsettledChange).toHaveBeenLastCalledWith(false)
  );
  const [first, second] = mockChange.mock.calls.map((call) => call[0]);
  expect(second.idempotencyKey).toBe(first.idempotencyKey);
  expect(second.data).toEqual(first.data);
});

it('완료 뒤 부모가 창을 남기면 적용 단추를 다시 열지 않고 닫기를 기다린다', async () => {
  mockChange.mockResolvedValue({
    changeId: 'c',
    changedItems: 1,
    gains: [],
    losses: [],
  });
  const onClose = open({ onUnsettledChange: jest.fn() });
  chooseReason();
  apply();

  await waitFor(() => expect(onClose).toHaveBeenCalledWith('completed'));
  expect(screen.getByRole('status')).toBeTruthy();
  expect(screen.queryByRole('button', { name: /적용/ })).toBeNull();

  fireEvent.click(screen.getByRole('button', { name: '닫기' }));
  expect(onClose).toHaveBeenLastCalledWith('dismissed');
});

it('5xx 도 같은 키로 다시 보내게 한다', async () => {
  mockChange.mockRejectedValueOnce(rejection(503));
  open();
  chooseReason();
  apply();

  expect(
    await screen.findByRole('button', { name: '같은 요청 다시 보내기' })
  ).toBeTruthy();
  expect(screen.queryByRole('button', { name: '우선으로 바꾸기' })).toBeNull();
});

it('STOCK_ALLOCATION_BUSY 뒤에는 잠시 뒤 다시 누를 수 있다', async () => {
  mockChange
    .mockRejectedValueOnce(rejection(409, 'STOCK_ALLOCATION_BUSY'))
    .mockResolvedValueOnce({
      changeId: 'c',
      changedItems: 1,
      gains: [],
      losses: [],
    });
  const onClose = open();
  chooseReason();
  apply();

  expect(await screen.findByText('잠시 뒤 다시 시도해 주세요')).toBeTruthy();
  apply();
  await waitFor(() => expect(onClose).toHaveBeenCalled());
  expect(mockChange).toHaveBeenCalledTimes(2);
  expect(mockChange.mock.calls[1][0].idempotencyKey).not.toBe(
    mockChange.mock.calls[0][0].idempotencyKey
  );
});

it('ALLOCATION_TIER_BLOCKED 면 미리보기를 다시 읽는다', async () => {
  mockChange.mockRejectedValue(rejection(409, 'ALLOCATION_TIER_BLOCKED'));
  open();
  chooseReason();
  apply();

  await waitFor(() => expect(refetch).toHaveBeenCalled());
});

it('404 면 취소된 주문이라고 알리고 적용 버튼을 거둔다', async () => {
  mockChange.mockRejectedValue(rejection(404));
  open();
  chooseReason();
  apply();

  expect(
    await screen.findByText('취소된 주문이라 순위를 바꿀 수 없습니다')
  ).toBeTruthy();
  expect(screen.queryByRole('button', { name: '우선으로 바꾸기' })).toBeNull();
  expect(screen.getByRole('button', { name: '닫기' })).toBeTruthy();
});

it('미리보기가 404 면 같은 안내만 보인다', () => {
  mockPreview.mockReturnValue({
    data: undefined,
    isPending: false,
    isFetching: false,
    isError: true,
    error: rejection(404),
    refetch,
  });
  open();

  expect(
    screen.getByText('취소된 주문이라 순위를 바꿀 수 없습니다')
  ).toBeTruthy();
  expect(screen.queryByRole('button', { name: '다시 시도' })).toBeNull();
  expect(screen.queryByRole('button', { name: '우선으로 바꾸기' })).toBeNull();
});

it('미리보기를 못 읽으면 적용 대신 다시 읽게 한다', () => {
  mockPreview.mockReturnValue({
    data: undefined,
    isPending: false,
    isFetching: false,
    isError: true,
    error: new Error('network'),
    refetch,
  });
  open();

  fireEvent.click(screen.getByRole('button', { name: '다시 시도' }));
  expect(refetch).toHaveBeenCalled();
  expect(screen.queryByRole('button', { name: '우선으로 바꾸기' })).toBeNull();
});

it('blocked 면 안내만 보이고 적용 버튼이 없다', () => {
  preview({ blocked: 'handed_over', gains: [], losses: [] });
  open();

  expect(
    screen.getByText('셀메이트로 내보내는 주문은 순위를 바꿀 수 없습니다')
  ).toBeTruthy();
  expect(screen.queryByRole('button', { name: '우선으로 바꾸기' })).toBeNull();
  expect(screen.queryByRole('radio')).toBeNull();
});

it('이미 그 순위면 한 줄만 보이고 적용 버튼이 없다', () => {
  preview({ nothingToChange: true, gains: [], losses: [], unaffected: [] });
  open();

  expect(screen.getByText('이미 «우선»입니다')).toBeTruthy();
  expect(screen.queryByRole('button', { name: '우선으로 바꾸기' })).toBeNull();
  expect(screen.queryByRole('radio')).toBeNull();
});

it('움직이는 재고가 없으면 한 줄 안내와 사유·적용 버튼을 보인다', () => {
  preview({ gains: [], losses: [], unaffected: [] });
  open();

  expect(screen.getByText('다른 주문의 재고는 움직이지 않습니다')).toBeTruthy();
  expect(screen.queryByRole('list', { name: '재고를 받습니다' })).toBeNull();
  expect(
    screen.getByRole('radio', { name: '다음 입고 때 먼저 보내기로 함' })
  ).toBeTruthy();
  expect(screen.getByRole('button', { name: '우선으로 바꾸기' })).toBeTruthy();
});

const reasonCodes = () =>
  screen.getAllByRole('radio').map((r) => r.getAttribute('value'));

it('미리보기의 지금 순위에 맞는 사유만 보인다', () => {
  preview({ tier: 'normal', from: 'hold' });
  open({ tier: 'normal' });
  expect(reasonCodes()).toEqual(['resume_allocation', 'undo', 'other']);
  cleanup();

  preview({ tier: 'normal', from: 'priority' });
  open({ tier: 'normal' });
  expect(reasonCodes()).toEqual(['can_wait', 'undo', 'other']);
  cleanup();

  preview({ tier: 'hold' });
  open({ tier: 'hold' });
  // 표의 순서를 따른다
  expect(reasonCodes()).toEqual([
    'can_wait',
    'exclude_from_allocation',
    'other',
  ]);
});

it('바뀌는 항목의 순위가 갈리면 보통으로 되돌리는 사유를 전부 보인다', () => {
  preview({ tier: 'normal', from: 'mixed' });
  open({ tier: 'normal' });
  expect(reasonCodes()).toHaveLength(7);
});

it('미리보기를 다시 읽어 지금 순위가 바뀌면 사유도 따라 바뀐다', () => {
  preview({ tier: 'normal', from: 'priority' });
  open({ tier: 'normal' });
  expect(reasonCodes()).toEqual(['can_wait', 'undo', 'other']);

  preview({ tier: 'normal', from: 'hold' });
  reread();
  expect(reasonCodes()).toEqual(['resume_allocation', 'undo', 'other']);
});

it('미리보기의 주문 번호가 오면 제목이 그것으로 바뀐다', () => {
  preview({ tier: 'hold', orderNos: ['A-1', 'A-2'] });
  open({ tier: 'hold', orderText: null });

  expect(
    screen.getByRole('heading', { name: '주문 A-1, A-2 을 «배정 보류»로' })
  ).toBeTruthy();
});

it('주문 번호를 모르고 미리보기도 읽는 중이면 «이 주문» 으로 부른다', () => {
  mockPreview.mockReturnValue({
    data: undefined,
    isPending: true,
    isFetching: true,
    isError: false,
    error: null,
    refetch,
  });
  open({ tier: 'low', orderText: null });

  expect(
    screen.getByRole('heading', { name: '이 주문을 «후순위»로' })
  ).toBeTruthy();
});

it('BLOCKED 로 거절돼 다시 읽은 미리보기가 blocked 면 안내 문장이 한 번만 보인다', async () => {
  mockChange.mockRejectedValue(rejection(409, 'ALLOCATION_TIER_BLOCKED'));
  open();
  chooseReason();
  apply();
  await waitFor(() => expect(refetch).toHaveBeenCalled());

  preview({ blocked: 'handed_over', gains: [], losses: [] });
  reread();

  expect(
    screen.getAllByText(/셀메이트(로 내보내는|나 입점사가 보내는) 주문은/)
  ).toHaveLength(1);
  expect(screen.queryByRole('alert')).toBeNull();
});

it('STALE 뒤 다시 읽기가 실패하면 옛 미리보기로 적용하게 두지 않고 다시 시도를 보인다', async () => {
  mockChange.mockRejectedValue(rejection(409, 'ALLOCATION_TIER_PREVIEW_STALE'));
  open();
  chooseReason();
  apply();
  await screen.findByText('그 사이 재고가 바뀌었습니다. 다시 확인해 주세요');

  // React Query 는 다시 읽기가 실패해도 옛 data 를 들고 있다
  mockPreview.mockReturnValue({
    ...mockPreview.mock.results[0].value,
    isError: true,
    error: new Error('network'),
  });
  reread();

  expect(screen.getByText('재고를 확인하지 못했습니다.')).toBeTruthy();
  expect(screen.queryByRole('button', { name: '우선으로 바꾸기' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: '다시 시도' }));
  expect(refetch).toHaveBeenCalledTimes(2);
});

it('움직이는 재고가 없어도 왜 영향이 없는지 «영향 없음» 목록은 보인다', () => {
  preview({ gains: [], losses: [] });
  open();

  expect(screen.getByText('다른 주문의 재고는 움직이지 않습니다')).toBeTruthy();
  expect(screen.getByRole('list', { name: '영향 없음' }).textContent).toContain(
    '주문 C-1002 — 영향 없음 (작업 중)'
  );
});

const radio = () =>
  screen.getByRole('radio', { name: '다음 입고 때 먼저 보내기로 함' });

it('창을 닫았다 같은 대상으로 다시 열면 사유·오류가 비어 있다', async () => {
  mockChange.mockRejectedValue(rejection(409, 'STOCK_ALLOCATION_BUSY'));
  const target = {
    fulfillmentOrderId: 'fo-1',
    orderText: 'A-1023',
    tier: 'priority' as const,
  };
  const { rerender } = render(
    <AllocationTierDialog target={target} onClose={jest.fn()} />
  );
  chooseReason();
  expect(radio().getAttribute('aria-checked')).toBe('true');
  apply();
  await screen.findByText('잠시 뒤 다시 시도해 주세요');

  rerender(<AllocationTierDialog target={null} onClose={jest.fn()} />);
  rerender(<AllocationTierDialog target={target} onClose={jest.fn()} />);

  expect(screen.queryByText('잠시 뒤 다시 시도해 주세요')).toBeNull();
  expect(radio().getAttribute('aria-checked')).toBe('false');
});
