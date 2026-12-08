/** @jest-environment jsdom */
import * as React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { CustomError } from '@/lib/api/customError';
import type {
  ConsignmentWaybillPage,
  ConsignmentWaybillQuery,
} from '@/lib/api/domains/orders/carrier-tracking.client';
import ConsignmentWaybillsTemplate from './template';

const mockWaybills = jest.fn<
  Promise<ConsignmentWaybillPage>,
  [ConsignmentWaybillQuery]
>();
const mockHolders = jest.fn();
const mockGranted = new Set<string>();

jest.mock('@/lib/api/domains/orders/carrier-tracking.client', () => ({
  carrierTrackingClient: {
    holderWaybills: (query: ConsignmentWaybillQuery) => mockWaybills(query),
  },
}));

jest.mock('@/lib/api/domains/inventory/holders.client', () => ({
  holdersClient: { list: (filters: unknown) => mockHolders(filters) },
}));

jest.mock('@/hooks/use-permission', () => ({
  useCan: (keys: string[]) => ({
    status: 'ready',
    allowed: keys.some((key) => mockGranted.has(key)),
  }),
}));

const HOLDER = { id: 'h-1', name: '위탁 업체 가', isOurAsset: false };

const page = (
  over: Partial<ConsignmentWaybillPage> = {}
): ConsignmentWaybillPage => ({
  rows: [
    {
      dispatchAttemptId: 'a1',
      attemptNo: 1,
      shipmentId: 'aaaaaaaa-0000-4000-8000-000000000001',
      shipmentStatus: 'shipped',
      carrier: 'HANJIN',
      carrierName: '한진택배',
      trackingNo: '100000000001',
      dispatchedAt: '2026-01-05T03:00:00.000Z',
      number: { state: 'old', reason: 'recalled' },
      pickup: 'scanned',
      carrierAnsweredAt: '2026-01-05T04:00:00.000Z',
    },
    {
      dispatchAttemptId: 'a2',
      attemptNo: 2,
      shipmentId: 'aaaaaaaa-0000-4000-8000-000000000001',
      shipmentStatus: 'shipped',
      carrier: 'HANJIN',
      carrierName: '한진택배',
      trackingNo: '100000000002',
      dispatchedAt: '2026-01-06T03:00:00.000Z',
      number: { state: 'current' },
      pickup: 'unknown',
      carrierAnsweredAt: '2026-01-06T04:00:00.000Z',
    },
  ],
  shipments: [
    {
      shipmentId: 'aaaaaaaa-0000-4000-8000-000000000001',
      orderNos: ['ORD-1'],
      handoverDispatchAttemptId: 'a2',
      attention: 'number_changed',
    },
  ],
  mixed: [
    {
      shipmentId: 'bbbbbbbb-0000-4000-8000-000000000002',
      reason: 'mixed_holder',
    },
  ],
  total: 2,
  from: '2026-01-01T00:00:00+09:00',
  to: '2026-01-08T00:00:00+09:00',
  limit: 50,
  offset: 0,
  ...over,
});

function renderScreen() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });

  return render(
    <QueryClientProvider client={queryClient}>
      <ConsignmentWaybillsTemplate />
    </QueryClientProvider>
  );
}

async function search(user: ReturnType<typeof userEvent.setup>) {
  await user.selectOptions(await screen.findByLabelText('화주'), HOLDER.id);
  await user.click(screen.getByRole('button', { name: '조회' }));
}

beforeEach(() => {
  mockWaybills.mockReset();
  mockHolders.mockReset();
  mockHolders.mockResolvedValue({
    data: [HOLDER],
    total: 1,
    page: 1,
    limit: 100,
  });
  mockGranted.clear();
  mockGranted.add('inventory.stock.read');
  mockGranted.add('fulfillment.shipment.read');
});

it('조회를 누르기 전에는 송장을 부르지 않고 그렇다고 말한다', async () => {
  renderScreen();

  await screen.findByLabelText('화주');
  expect(screen.getByText(/«조회»를 눌러 주세요/)).toBeTruthy();
  expect(mockWaybills).not.toHaveBeenCalled();
  expect(mockHolders).toHaveBeenCalledWith({ isOurAsset: false, limit: 100 });
});

it('고른 화주·한국 시간 기간·첫 쪽으로 부르고, 현재/옛 번호와 접수 미확인·섞인 상자를 나눠 보인다', async () => {
  const user = userEvent.setup();
  mockWaybills.mockResolvedValue(page());
  renderScreen();

  fireEvent.change(screen.getByLabelText('출고일 시작'), {
    target: { value: '2026-01-01' },
  });
  fireEvent.change(screen.getByLabelText('출고일 끝'), {
    target: { value: '2026-01-07' },
  });
  await search(user);

  expect(mockWaybills).toHaveBeenCalledWith({
    holderId: HOLDER.id,
    from: '2026-01-01T00:00:00+09:00',
    to: '2026-01-08T00:00:00+09:00',
    limit: 50,
    offset: 0,
    needsCheck: false,
  });
  expect(await screen.findByText('현재 번호')).toBeTruthy();
  expect(screen.getByText('옛 번호 · 출고를 되돌림')).toBeTruthy();
  expect(screen.getByText('접수 미확인')).toBeTruthy();
  expect(screen.getByRole('note').textContent).toContain('상자 bbbbbbbb');
  expect(screen.getByRole('note').textContent).not.toContain(
    '번호가 바뀌었거나'
  );
  expect(
    screen.getByText(/위탁 업체 가 · 2026-01-01 ~ 2026-01-07/)
  ).toBeTruthy();
});

it('상자를 라벨 주문번호로 보이고, 번호가 바뀐 상자를 알리며, 복사는 현재 번호만 담는다', async () => {
  const user = userEvent.setup();
  const writeText = jest.fn<Promise<void>, [string]>().mockResolvedValue();
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText },
  });
  mockWaybills.mockResolvedValue(page());
  renderScreen();
  await search(user);

  expect(await screen.findByText('ORD-1')).toBeTruthy();
  expect(
    screen.getByText(
      '번호가 바뀐 상자 — 옛 번호를 이미 알렸다면 현재 번호로 정정해 주세요'
    )
  ).toBeTruthy();
  expect(
    screen.getByText(/번호가 바뀐 상자가 1개 있어요/).textContent
  ).toContain('다른 쪽까지 찾으려면 «다시 확인할 상자만»을 켜고 조회해 주세요');

  await user.click(
    screen.getByRole('button', { name: '이 쪽 현재 번호 1건 복사' })
  );

  expect(writeText).toHaveBeenCalledTimes(1);
  const copied = writeText.mock.calls[0][0];
  expect(copied).toContain('ORD-1\t한진택배\t100000000002\t접수 미확인');
  expect(copied).not.toContain('100000000001');
});

it('현재 번호가 없는 쪽은 복사할 수 없다', async () => {
  const user = userEvent.setup();
  const base = page();
  mockWaybills.mockResolvedValue(
    page({
      rows: [base.rows[0]],
      shipments: [
        {
          ...base.shipments[0],
          handoverDispatchAttemptId: null,
          attention: 'no_current_number',
        },
      ],
    })
  );
  renderScreen();
  await search(user);

  expect(
    await screen.findByText(
      '업체에 알릴 현재 번호가 없어요 — 옛 번호를 이미 알렸다면 그 번호는 지금 쓰지 않는 번호예요'
    )
  ).toBeTruthy();
  expect(
    (
      screen.getByRole('button', {
        name: '이 쪽 현재 번호 0건 복사',
      }) as HTMLButtonElement
    ).disabled
  ).toBe(true);
});

it('권한 거절을 0건처럼 보이지 않는다', async () => {
  const user = userEvent.setup();
  mockWaybills.mockRejectedValue(
    new CustomError({ message: 'Forbidden', statusCode: 403 })
  );
  renderScreen();

  await search(user);

  expect((await screen.findByRole('alert')).textContent).toContain('권한');
  expect(screen.queryByText('이 기간에 출고한 상자가 없어요.')).toBeNull();
});

it('서버 오류는 화면에서 다시 부르지 않는다 — 요청 재시도는 공통 클라이언트가 한다', async () => {
  const user = userEvent.setup();
  mockWaybills.mockRejectedValue(
    new CustomError({ message: 'Internal', statusCode: 500 })
  );
  renderScreen();

  await search(user);

  expect((await screen.findByRole('alert')).textContent).toContain(
    '불러오지 못했어요'
  );
  expect(mockWaybills).toHaveBeenCalledTimes(1);
});

it('없는 화주는 다시 고르라고 말한다', async () => {
  const user = userEvent.setup();
  mockWaybills.mockRejectedValue(
    new CustomError({ message: 'Not Found', statusCode: 404 })
  );
  renderScreen();

  await search(user);

  expect((await screen.findByRole('alert')).textContent).toContain(
    '화주를 찾지 못했어요'
  );
});

it('기간 안 상자가 없으면 0건을 말한다', async () => {
  const user = userEvent.setup();
  mockWaybills.mockResolvedValue(
    page({ rows: [], shipments: [], mixed: [], total: 0 })
  );
  renderScreen();

  await search(user);

  expect(
    await screen.findByText('이 기간에 출고한 상자가 없어요.')
  ).toBeTruthy();
});

it('31일을 넘는 기간은 부르지 않고 고치라고 말한다', async () => {
  const user = userEvent.setup();
  renderScreen();

  fireEvent.change(screen.getByLabelText('출고일 시작'), {
    target: { value: '2026-01-01' },
  });
  fireEvent.change(screen.getByLabelText('출고일 끝'), {
    target: { value: '2026-02-01' },
  });
  await search(user);

  expect(screen.getByRole('alert').textContent).toContain('31일');
  expect(mockWaybills).not.toHaveBeenCalled();
});

it('다음 쪽을 부르는 동안 앞 쪽 번호를 새 쪽처럼 보이지 않는다', async () => {
  const user = userEvent.setup();
  let resolveNext: (value: ConsignmentWaybillPage) => void = () => undefined;
  mockWaybills
    .mockResolvedValueOnce(page({ total: 120 }))
    .mockImplementationOnce(
      () =>
        new Promise<ConsignmentWaybillPage>((resolve) => {
          resolveNext = resolve;
        })
    );
  renderScreen();

  await search(user);
  await screen.findByText('100000000002');
  await user.click(screen.getByRole('button', { name: '다음' }));

  expect(mockWaybills).toHaveBeenLastCalledWith(
    expect.objectContaining({ offset: 50 })
  );
  expect(await screen.findByText('불러오는 중…')).toBeTruthy();
  expect(screen.queryByText('100000000002')).toBeNull();

  resolveNext(
    page({ total: 120, offset: 50, rows: [], shipments: [], mixed: [] })
  );

  expect(await screen.findByText(/이 쪽에는 상자가 없어요/)).toBeTruthy();
});

it('화주 목록 권한이 없으면 화주를 부르지 않고 어느 권한인지 말한다', async () => {
  mockGranted.delete('inventory.stock.read');
  renderScreen();

  expect(screen.getByText(/화주 목록을 볼 권한\(재고 조회\)/)).toBeTruthy();
  expect(
    (screen.getByRole('button', { name: '조회' }) as HTMLButtonElement).disabled
  ).toBe(true);
  expect(mockHolders).not.toHaveBeenCalled();
});

it('같은 조건으로 다시 조회하면 지금 값을 다시 받는다', async () => {
  const user = userEvent.setup();
  mockWaybills.mockResolvedValue(page());
  renderScreen();

  await search(user);
  await screen.findByText('100000000002');
  await user.click(screen.getByRole('button', { name: '조회' }));

  await waitFor(() => expect(mockWaybills).toHaveBeenCalledTimes(2));
});

it('다시 불러오는 동안에는 앞서 받은 번호를 복사하지 못한다', async () => {
  const user = userEvent.setup();
  let release: (value: ConsignmentWaybillPage) => void = () => {};
  mockWaybills.mockResolvedValueOnce(page()).mockImplementationOnce(
    () =>
      new Promise<ConsignmentWaybillPage>((resolve) => {
        release = resolve;
      })
  );
  renderScreen();

  await search(user);
  const copy = (await screen.findByRole('button', {
    name: '이 쪽 현재 번호 1건 복사',
  })) as HTMLButtonElement;
  expect(copy.disabled).toBe(false);

  await user.click(screen.getByRole('button', { name: '조회' }));
  await waitFor(() => expect(mockWaybills).toHaveBeenCalledTimes(2));
  expect(copy.disabled).toBe(true);

  release(page());
  await waitFor(() => expect(copy.disabled).toBe(false));
});

it('다시 확인할 상자만 켜고 조회하면 기간 전체에서 그 상자만 첫 쪽부터 부르고, 끄고 조회하면 전부 부른다', async () => {
  const user = userEvent.setup();
  const writeText = jest.fn<Promise<void>, [string]>().mockResolvedValue();
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText },
  });
  mockWaybills.mockResolvedValue(page({ mixed: [], total: 1 }));
  renderScreen();

  await user.click(screen.getByLabelText(/다시 확인할 상자만/));
  await search(user);

  expect(mockWaybills).toHaveBeenLastCalledWith(
    expect.objectContaining({ needsCheck: true, offset: 0 })
  );
  expect(await screen.findByText(/출고 · 다시 확인할 상자만/)).toBeTruthy();
  // 정정 목록 — 고른 상자의 주문번호와 현재 번호만
  expect(screen.queryByText(/다른 쪽까지 찾으려면/)).toBeNull();
  await user.click(
    screen.getByRole('button', { name: '이 쪽 현재 번호 1건 복사' })
  );
  expect(writeText.mock.calls[0][0]).toContain('ORD-1\t한진택배\t100000000002');

  await user.click(screen.getByLabelText(/다시 확인할 상자만/));
  await user.click(screen.getByRole('button', { name: '조회' }));

  await waitFor(() =>
    expect(mockWaybills).toHaveBeenLastCalledWith(
      expect.objectContaining({ needsCheck: false, offset: 0 })
    )
  );
});

it('다시 확인할 상자가 기간에 없으면 그렇다고 말한다', async () => {
  const user = userEvent.setup();
  mockWaybills.mockResolvedValue(
    page({ rows: [], shipments: [], mixed: [], total: 0 })
  );
  renderScreen();

  await user.click(screen.getByLabelText(/다시 확인할 상자만/));
  await search(user);

  expect(
    await screen.findByText('이 기간에 다시 확인할 상자가 없어요.')
  ).toBeTruthy();
});

it('다시 확인할 상자만 볼 때 섞인 상자는 번호 조건으로 고른 것이라고 말하고, 복사에 넣지 않는다', async () => {
  const user = userEvent.setup();
  const writeText = jest.fn<Promise<void>, [string]>().mockResolvedValue();
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText },
  });
  mockWaybills.mockResolvedValue(page());
  renderScreen();

  await user.click(screen.getByLabelText(/다시 확인할 상자만/));
  await search(user);

  const note = await screen.findByRole('note');
  expect(note.textContent).toContain('상자 bbbbbbbb');
  expect(note.textContent).toContain(
    '이 상자들도 번호가 바뀌었거나 현재 번호가 없어요'
  );
  await user.click(
    screen.getByRole('button', { name: '이 쪽 현재 번호 1건 복사' })
  );
  expect(writeText.mock.calls[0][0]).not.toContain('bbbbbbbb');
});
