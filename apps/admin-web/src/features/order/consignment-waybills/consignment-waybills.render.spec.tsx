/** @jest-environment jsdom */
import * as React from 'react';
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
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
const mockRecordHandover = jest.fn();
const mockRecordRevocation = jest.fn();
const mockHolders = jest.fn();
const mockGranted = new Set<string>();

jest.mock('@/lib/api/domains/orders/carrier-tracking.client', () => ({
  carrierTrackingClient: {
    holderWaybills: (query: ConsignmentWaybillQuery) => mockWaybills(query),
    recordHandover: (request: unknown, key: string) =>
      mockRecordHandover(request, key),
    recordRevocation: (request: unknown, key: string) =>
      mockRecordRevocation(request, key),
  },
}));

jest.mock('@/lib/services/users/queries', () => ({
  useStaffNames: (_ids: string[], { enabled }: { enabled: boolean }) => ({
    data: enabled ? new Map([['u-1', '김담당']]) : undefined,
  }),
}));

jest.mock('@/lib/api/domains/inventory/holders.client', () => ({
  holdersClient: { list: (filters: unknown) => mockHolders(filters) },
}));

jest.mock('@/hooks/use-permission', () => ({
  useCan: (keys: string[]) => ({
    status: 'ready',
    allowed: keys.some((key) => mockGranted.has(key)),
  }),
  useCanRun: (...actions: { permission: readonly string[] }[]) => ({
    status: 'ready',
    allowed: actions.every((action) =>
      action.permission.every((key) => mockGranted.has(key))
    ),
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
      handover: { state: 'not_handed' },
      sameOrderHandovers: [],
      sameOrderHandoversTruncated: false,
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
  mockRecordHandover.mockReset();
  mockRecordRevocation.mockReset();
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

const OLD_RECORD = {
  dispatchAttemptId: 'a1',
  trackingNo: '100000000001',
  handedOverAt: '2026-01-05T03:00:00.000Z',
  recordedBy: 'u-1',
  method: 'excel' as const,
  kind: 'handover' as const,
};

function clipboard() {
  const writeText = jest.fn<Promise<void>, [string]>().mockResolvedValue();
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText },
  });
  return writeText;
}

describe('업체에 알렸음 기록', () => {
  let keySeq = 0;
  beforeEach(() => {
    keySeq = 0;
    window.sessionStorage.clear();
    Object.defineProperty(globalThis.crypto, 'randomUUID', {
      configurable: true,
      value: () =>
        `00000000-0000-4000-8000-${String(++keySeq).padStart(12, '0')}`,
    });
    mockGranted.add('fulfillment.consignment.notify');
    mockGranted.add('iam.staff_name.read');
  });

  it('복사한 번호를 고른 수단으로 기록한다 — 수단을 고르기 전에는 누를 수 없다', async () => {
    const user = userEvent.setup();
    clipboard();
    mockWaybills.mockResolvedValue(page());
    mockRecordHandover.mockResolvedValue({
      recorded: 1,
      handedOverAt: '2026-01-06T05:00:00.000Z',
      previouslyRecorded: [],
    });
    renderScreen();
    await search(user);

    await user.click(
      await screen.findByRole('button', { name: '이 쪽 현재 번호 1건 복사' })
    );
    const record = screen.getByRole('button', {
      name: '복사한 번호를 알렸음으로 기록',
    }) as HTMLButtonElement;
    expect(record.disabled).toBe(true);

    await user.selectOptions(screen.getByLabelText('알린 수단'), 'messenger');
    await user.click(record);

    await waitFor(() => expect(mockRecordHandover).toHaveBeenCalledTimes(1));
    expect(mockRecordHandover.mock.calls[0][0]).toEqual({
      holderId: HOLDER.id,
      dispatchAttemptIds: ['a2'],
      method: 'messenger',
    });
    await waitFor(() =>
      expect(
        screen.queryByRole('button', { name: '복사한 번호를 알렸음으로 기록' })
      ).toBeNull()
    );
  });

  it('응답을 못 받으면 결과를 모른다고 하고, 같은 키·같은 내용으로 다시 보낸다', async () => {
    const user = userEvent.setup();
    clipboard();
    mockWaybills.mockResolvedValue(page());
    mockRecordHandover
      .mockRejectedValueOnce(new Error('Network Error'))
      .mockResolvedValueOnce({
        recorded: 1,
        handedOverAt: '2026-01-06T05:00:00.000Z',
        previouslyRecorded: [],
      });
    renderScreen();
    await search(user);

    await user.click(
      await screen.findByRole('button', { name: '이 쪽 현재 번호 1건 복사' })
    );
    await user.selectOptions(screen.getByLabelText('알린 수단'), 'excel');
    await user.click(
      screen.getByRole('button', { name: '복사한 번호를 알렸음으로 기록' })
    );

    expect(
      await screen.findByText(/기록됐는지 확인하지 못했어요/)
    ).toBeTruthy();
    // 결과를 모르는 동안 복사 목록을 바꾸지 못한다
    expect(
      (
        screen.getByRole('button', {
          name: '이 쪽 현재 번호 1건 복사',
        }) as HTMLButtonElement
      ).disabled
    ).toBe(true);

    await user.click(
      screen.getByRole('button', { name: '같은 내용으로 다시 확인' })
    );
    await waitFor(() => expect(mockRecordHandover).toHaveBeenCalledTimes(2));
    expect(mockRecordHandover.mock.calls[1]).toEqual(
      mockRecordHandover.mock.calls[0]
    );
  });

  it('기록을 보내는 동안에는 복사 목록을 바꾸지 못한다', async () => {
    const user = userEvent.setup();
    clipboard();
    mockWaybills.mockResolvedValue(page());
    mockRecordHandover.mockImplementation(() => new Promise(() => {}));
    renderScreen();
    await search(user);

    const copy = (await screen.findByRole('button', {
      name: '이 쪽 현재 번호 1건 복사',
    })) as HTMLButtonElement;
    await user.click(copy);
    await user.selectOptions(screen.getByLabelText('알린 수단'), 'excel');
    await user.click(
      screen.getByRole('button', { name: '복사한 번호를 알렸음으로 기록' })
    );

    await waitFor(() => expect(copy.disabled).toBe(true));
  });

  it('응답을 못 받은 뒤 목록까지 못 불러와도, 다시 조회하면 같은 키·같은 본문으로 다시 확인한다', async () => {
    const user = userEvent.setup();
    clipboard();
    mockWaybills
      .mockResolvedValueOnce(page())
      .mockRejectedValueOnce(new CustomError({ message: 'x', statusCode: 503 }))
      .mockResolvedValue(page());
    mockRecordHandover
      .mockRejectedValueOnce(new Error('Network Error'))
      .mockResolvedValueOnce({
        recorded: 1,
        handedOverAt: '2026-01-06T05:00:00.000Z',
        previouslyRecorded: [],
      });
    renderScreen();
    await search(user);

    await user.click(
      await screen.findByRole('button', { name: '이 쪽 현재 번호 1건 복사' })
    );
    await user.selectOptions(screen.getByLabelText('알린 수단'), 'excel');
    await user.click(
      screen.getByRole('button', { name: '복사한 번호를 알렸음으로 기록' })
    );

    expect(
      await screen.findByText(/기록됐는지 확인하지 못했어요/)
    ).toBeTruthy();

    await user.click(screen.getByRole('button', { name: '조회' }));
    await user.click(
      await screen.findByRole('button', { name: '같은 내용으로 다시 확인' })
    );
    await waitFor(() => expect(mockRecordHandover).toHaveBeenCalledTimes(2));
    expect(mockRecordHandover.mock.calls[1]).toEqual(
      mockRecordHandover.mock.calls[0]
    );
  });

  it('응답을 못 받고 새로고침해도, 다시 조회하면 같은 키·같은 본문으로 다시 확인하고 끝나면 지운다', async () => {
    const user = userEvent.setup();
    clipboard();
    const ids = {
      shipment: 'aaaaaaaa-0000-4000-8000-000000000001',
      attempt: 'aaaaaaaa-0000-4000-8000-0000000000a2',
    };
    const base = page();
    const withUuid = page({
      rows: base.rows.map((r) =>
        r.dispatchAttemptId === 'a2'
          ? { ...r, dispatchAttemptId: ids.attempt }
          : r
      ),
      shipments: [
        { ...base.shipments[0], handoverDispatchAttemptId: ids.attempt },
      ],
    });
    mockWaybills.mockResolvedValue(withUuid);
    mockRecordHandover
      .mockRejectedValueOnce(new Error('Network Error'))
      .mockResolvedValueOnce({
        recorded: 1,
        handedOverAt: '2026-01-06T05:00:00.000Z',
        previouslyRecorded: [],
      });
    const first = renderScreen();
    await search(user);

    await user.click(
      await screen.findByRole('button', { name: '이 쪽 현재 번호 1건 복사' })
    );
    await user.selectOptions(screen.getByLabelText('알린 수단'), 'email');
    await user.click(
      screen.getByRole('button', { name: '복사한 번호를 알렸음으로 기록' })
    );
    expect(
      await screen.findByText(/기록됐는지 확인하지 못했어요/)
    ).toBeTruthy();

    // 새로고침 — 화면 상태는 사라지고 sessionStorage 만 남는다
    first.unmount();
    renderScreen();
    await search(user);

    await user.click(
      await screen.findByRole('button', { name: '같은 내용으로 다시 확인' })
    );
    await waitFor(() => expect(mockRecordHandover).toHaveBeenCalledTimes(2));
    expect(mockRecordHandover.mock.calls[1]).toEqual(
      mockRecordHandover.mock.calls[0]
    );
    expect(mockRecordHandover.mock.calls[0][0]).toEqual({
      holderId: HOLDER.id,
      dispatchAttemptIds: [ids.attempt],
      method: 'email',
    });
    await waitFor(() =>
      expect(
        screen.queryByRole('button', { name: '같은 내용으로 다시 확인' })
      ).toBeNull()
    );
    expect(window.sessionStorage.length).toBe(0);
  });

  it('기록 키를 보관하지 못하면 보내지 않는다', async () => {
    const user = userEvent.setup();
    clipboard();
    mockWaybills.mockResolvedValue(page());
    const setItem = jest
      .spyOn(Storage.prototype, 'setItem')
      .mockImplementation(() => {
        throw new Error('quota');
      });
    try {
      renderScreen();
      await search(user);
      await user.click(
        await screen.findByRole('button', { name: '이 쪽 현재 번호 1건 복사' })
      );
      await user.selectOptions(screen.getByLabelText('알린 수단'), 'excel');
      await user.click(
        screen.getByRole('button', { name: '복사한 번호를 알렸음으로 기록' })
      );
      expect(
        await screen.findByText(
          /기록 키를 보관하지 못해 기록을 시작하지 않았어요/
        )
      ).toBeTruthy();
      expect(mockRecordHandover).not.toHaveBeenCalled();
    } finally {
      setItem.mockRestore();
    }
  });

  it('번호가 그새 바뀌어 거절되면 아무것도 남지 않았다고 하고 다시 조회하라고 한다', async () => {
    const user = userEvent.setup();
    clipboard();
    mockWaybills.mockResolvedValue(page());
    mockRecordHandover.mockRejectedValue(
      new CustomError({ message: 'stale', statusCode: 409 })
    );
    renderScreen();
    await search(user);

    await user.click(
      await screen.findByRole('button', { name: '이 쪽 현재 번호 1건 복사' })
    );
    await user.selectOptions(screen.getByLabelText('알린 수단'), 'excel');
    await user.click(
      screen.getByRole('button', { name: '복사한 번호를 알렸음으로 기록' })
    );

    expect(
      await screen.findByText(/아무것도 남기지 않았어요\. 다시 조회한 뒤/)
    ).toBeTruthy();
  });

  it('권한이 없으면 기록 버튼을 보이지 않는다 — 복사는 된다', async () => {
    mockGranted.delete('fulfillment.consignment.notify');
    const user = userEvent.setup();
    const writeText = clipboard();
    mockWaybills.mockResolvedValue(page());
    renderScreen();
    await search(user);

    await user.click(
      await screen.findByRole('button', { name: '이 쪽 현재 번호 1건 복사' })
    );
    expect(writeText).toHaveBeenCalledTimes(1);
    expect(
      screen.queryByRole('button', { name: '복사한 번호를 알렸음으로 기록' })
    ).toBeNull();
  });

  it('정정 필요 상자는 옛 번호를 알린 사람을 보이고, 지금 번호 하나만 복사해 기록한다', async () => {
    const user = userEvent.setup();
    const writeText = clipboard();
    const base = page();
    mockWaybills.mockResolvedValue(
      page({
        shipments: [
          {
            ...base.shipments[0],
            handover: { state: 'correction_needed', lastOld: OLD_RECORD },
          },
        ],
      })
    );
    mockRecordHandover.mockResolvedValue({
      recorded: 1,
      handedOverAt: '2026-01-06T05:00:00.000Z',
      previouslyRecorded: [],
    });
    renderScreen();
    await search(user);

    expect(await screen.findByText('정정 필요')).toBeTruthy();
    expect(
      screen.getByText(/옛 번호 · 김담당 · .* · 엑셀 · 100000000001 알림/)
    ).toBeTruthy();

    await user.click(screen.getByRole('button', { name: '지금 번호 복사' }));
    expect(writeText.mock.calls[0][0]).toContain('100000000002');
    expect(
      screen.getByText(
        '복사한 번호를 업체에 알렸으면 기록해 주세요 — ORD-1 지금 번호'
      )
    ).toBeTruthy();
    await user.selectOptions(screen.getByLabelText('알린 수단'), 'phone');
    await user.click(
      screen.getByRole('button', { name: '복사한 번호를 알렸음으로 기록' })
    );
    await waitFor(() =>
      expect(mockRecordHandover.mock.calls[0][0]).toEqual({
        holderId: HOLDER.id,
        dispatchAttemptIds: ['a2'],
        method: 'phone',
      })
    );
  });

  it('지금 번호까지 알린 상자는 정정하라고 하지 않고, 정정이 남은 상자만 센다', async () => {
    const user = userEvent.setup();
    const base = page();
    const done: ConsignmentWaybillPage['shipments'][number] = {
      ...base.shipments[0],
      handover: {
        state: 'handed',
        last: {
          ...OLD_RECORD,
          dispatchAttemptId: 'a2',
          trackingNo: '100000000002',
        },
      },
    };
    mockWaybills.mockResolvedValue(page({ shipments: [done] }));
    const first = renderScreen();
    await search(user);

    expect(await screen.findByText('전달함')).toBeTruthy();
    expect(screen.queryAllByText(/번호가 바뀐 상자/)).toHaveLength(0);
    first.unmount();

    const openId = 'cccccccc-0000-4000-8000-000000000003';
    mockWaybills.mockResolvedValue(
      page({
        rows: [
          ...base.rows,
          ...base.rows.map((r) => ({
            ...r,
            dispatchAttemptId: `${r.dispatchAttemptId}-open`,
            shipmentId: openId,
          })),
        ],
        shipments: [
          done,
          {
            ...base.shipments[0],
            shipmentId: openId,
            orderNos: ['ORD-2'],
            handoverDispatchAttemptId: 'a2-open',
            handover: { state: 'correction_needed', lastOld: OLD_RECORD },
          },
        ],
      })
    );
    renderScreen();
    await search(user);

    expect(await screen.findByText('정정 필요')).toBeTruthy();
    expect(screen.getByText(/번호가 바뀐 상자가 1개 있어요/)).toBeTruthy();
    expect(screen.getAllByText(/^번호가 바뀐 상자 —/)).toHaveLength(1);
  });

  function invalidBoxPage(state: 'handed_number_invalid' | 'revoked') {
    const base = page();
    return page({
      rows: [base.rows[0]],
      shipments: [
        {
          ...base.shipments[0],
          handoverDispatchAttemptId: null,
          attention: 'no_current_number',
          handover:
            state === 'revoked'
              ? {
                  state,
                  last: { ...OLD_RECORD, kind: 'revoke', method: 'phone' },
                }
              : { state, lastOld: OLD_RECORD },
        },
      ],
    });
  }

  async function revokeOnce(user: ReturnType<typeof userEvent.setup>) {
    await user.selectOptions(
      await screen.findByLabelText('알린 수단'),
      'phone'
    );
    await user.click(screen.getByRole('button', { name: '무효 알림 기록' }));
  }

  it('무효 알림이 남았는데 응답만 잃어 상자가 «무효 알림함»으로 바뀌어도 같은 키로 결과를 확인하고 지운다', async () => {
    const user = userEvent.setup();
    mockWaybills
      .mockResolvedValueOnce(invalidBoxPage('handed_number_invalid'))
      .mockResolvedValue(invalidBoxPage('revoked'));
    mockRecordRevocation
      .mockRejectedValueOnce(new Error('Network Error'))
      .mockResolvedValueOnce({
        revoked: 0,
        revokedAt: '2026-01-06T05:00:00.000Z',
        previouslyRevoked: [],
      });
    renderScreen();
    await search(user);
    await revokeOnce(user);

    expect(await screen.findByText('무효 알림함')).toBeTruthy();
    expect(screen.queryByRole('button', { name: '무효 알림 기록' })).toBeNull();
    await user.click(
      await screen.findByRole('button', { name: '같은 내용으로 다시 확인' })
    );
    await waitFor(() => expect(mockRecordRevocation).toHaveBeenCalledTimes(2));
    expect(mockRecordRevocation.mock.calls[1]).toEqual(
      mockRecordRevocation.mock.calls[0]
    );
    await waitFor(() =>
      expect(
        screen.queryByRole('button', { name: '같은 내용으로 다시 확인' })
      ).toBeNull()
    );
    expect(window.sessionStorage.length).toBe(0);
  });

  it('같은 키를 서버가 아직 처리 중이면(409) 보관을 지우지 않고 다시 확인하게 한다', async () => {
    const user = userEvent.setup();
    mockWaybills.mockResolvedValue(invalidBoxPage('handed_number_invalid'));
    mockRecordRevocation
      .mockRejectedValueOnce(new Error('Network Error'))
      .mockRejectedValueOnce(
        new CustomError({
          message: 'in progress',
          statusCode: 409,
          response: { code: 'FULFILLMENT_COMMAND_IN_PROGRESS' },
        })
      );
    renderScreen();
    await search(user);
    await revokeOnce(user);

    await user.click(
      await screen.findByRole('button', { name: '같은 내용으로 다시 확인' })
    );
    expect(
      await screen.findByText(/서버가 아직 처리하는 중이에요/)
    ).toBeTruthy();
    expect(
      screen.getByRole('button', { name: '같은 내용으로 다시 확인' })
    ).toBeTruthy();
    expect(screen.queryByText(/아무것도 남기지 않았어요/)).toBeNull();
    expect(window.sessionStorage.length).toBe(1);
  });

  it('처리 중(409)인 기록은 버릴 수 없다 — 버리면 새 키로 한 번 더 남길 수 있다', async () => {
    const user = userEvent.setup();
    mockWaybills.mockResolvedValue(invalidBoxPage('handed_number_invalid'));
    mockRecordRevocation
      .mockRejectedValueOnce(new Error('Network Error'))
      .mockRejectedValueOnce(
        new CustomError({
          message: 'in progress',
          statusCode: 409,
          response: { code: 'FULFILLMENT_COMMAND_IN_PROGRESS' },
        })
      );
    renderScreen();
    await search(user);
    await revokeOnce(user);
    await user.click(
      await screen.findByRole('button', { name: '같은 내용으로 다시 확인' })
    );
    expect(
      await screen.findByText(/서버가 아직 처리하는 중이에요/)
    ).toBeTruthy();
    expect(
      screen.queryByRole('button', { name: '보관한 기록 버리기' })
    ).toBeNull();
  });

  it('응답을 기다리는 사이 다른 화주를 조회하면, 늦게 온 결과 모름은 그 화주 화면에 끼지 않고 원래 화주 자리에 남는다', async () => {
    const user = userEvent.setup();
    const OTHER = { id: 'h-2', name: '위탁 업체 나', isOurAsset: false };
    mockHolders.mockResolvedValue({
      data: [HOLDER, OTHER],
      total: 2,
      page: 1,
      limit: 100,
    });
    mockWaybills.mockResolvedValue(invalidBoxPage('handed_number_invalid'));
    let fail: (e: Error) => void = () => undefined;
    mockRecordRevocation.mockImplementationOnce(
      () =>
        new Promise((_, reject) => {
          fail = reject;
        })
    );
    renderScreen();
    await search(user);
    await revokeOnce(user);

    await user.selectOptions(screen.getByLabelText('화주'), OTHER.id);
    await user.click(screen.getByRole('button', { name: '조회' }));
    await waitFor(() =>
      expect(mockWaybills).toHaveBeenLastCalledWith(
        expect.objectContaining({ holderId: OTHER.id })
      )
    );
    await act(async () => fail(new Error('Network Error')));

    expect(
      screen.queryByRole('button', { name: '같은 내용으로 다시 확인' })
    ).toBeNull();
    expect(
      window.sessionStorage.getItem(
        `consignment-record-outcome:${HOLDER.id}:revocation:${invalidBoxPage('handed_number_invalid').shipments[0].shipmentId}`
      )
    ).not.toBeNull();

    await search(user);
    expect(
      await screen.findByRole('button', { name: '같은 내용으로 다시 확인' })
    ).toBeTruthy();
  });

  it('같은 키가 다른 내용으로 쓰였으면(409) 확인할 수 없다고 말하고, 상태를 본 뒤 버릴 수 있다', async () => {
    const user = userEvent.setup();
    mockWaybills.mockResolvedValue(invalidBoxPage('handed_number_invalid'));
    mockRecordRevocation
      .mockRejectedValueOnce(new Error('Network Error'))
      .mockRejectedValueOnce(
        new CustomError({
          message: 'mismatch',
          statusCode: 409,
          response: { code: 'FULFILLMENT_IDEMPOTENCY_MISMATCH' },
        })
      );
    renderScreen();
    await search(user);
    await revokeOnce(user);

    await user.click(
      await screen.findByRole('button', { name: '같은 내용으로 다시 확인' })
    );
    expect(
      await screen.findByText(/이 화면에서는 결과를 확인할 수 없어요/)
    ).toBeTruthy();
    expect(window.sessionStorage.length).toBe(1);

    await user.click(
      screen.getByRole('button', { name: '보관한 기록 버리기' })
    );
    expect(window.sessionStorage.length).toBe(0);
    expect(
      screen.queryByRole('button', { name: '같은 내용으로 다시 확인' })
    ).toBeNull();
    expect(screen.getByRole('button', { name: '무효 알림 기록' })).toBeTruthy();
  });

  const OTHER_HOLDER = { id: 'h-2', name: '위탁 업체 나', isOurAsset: false };
  const MISMATCH = new CustomError({
    message: 'mismatch',
    statusCode: 409,
    response: { code: 'FULFILLMENT_IDEMPOTENCY_MISMATCH' },
  });

  /** 두 화주 모두 같은 종류(알렸음)의 결과 모름 기록을 들고 있다 */
  function keepPendingForBothHolders() {
    mockHolders.mockResolvedValue({
      data: [HOLDER, OTHER_HOLDER],
      total: 2,
      page: 1,
      limit: 100,
    });
    mockWaybills.mockResolvedValue(page());
    [HOLDER, OTHER_HOLDER].forEach((holder, i) =>
      window.sessionStorage.setItem(
        `consignment-record-outcome:${holder.id}:handover`,
        JSON.stringify({
          body: {
            kind: 'handover',
            request: {
              holderId: holder.id,
              dispatchAttemptIds: [`aaaaaaaa-0000-4000-8000-0000000000a${i}`],
              method: i === 0 ? 'excel' : 'phone',
            },
          },
          idempotencyKey: `00000000-0000-4000-8000-00000000009${i}`,
          at: 1,
        })
      )
    );
  }

  async function searchOther(user: ReturnType<typeof userEvent.setup>) {
    await user.selectOptions(screen.getByLabelText('화주'), OTHER_HOLDER.id);
    await user.click(screen.getByRole('button', { name: '조회' }));
    // 다른 화주의 보관 기록이 보일 때까지 — 수단으로 가린다
    await screen.findByText(/업체에 알렸음 기록 · 출고 1건 · 전화/);
  }

  const discardButton = () =>
    screen.queryByRole('button', { name: '보관한 기록 버리기' });

  it('불일치(409) 안내는 다른 화주 화면에 붙지 않고, 원래 화주를 다시 조회하면 버리기와 함께 남아 있다', async () => {
    const user = userEvent.setup();
    keepPendingForBothHolders();
    mockRecordHandover.mockRejectedValueOnce(MISMATCH);
    renderScreen();
    await search(user);
    await user.click(
      await screen.findByRole('button', { name: '같은 내용으로 다시 확인' })
    );
    await waitFor(() => expect(discardButton()).not.toBeNull());

    await searchOther(user);
    expect(discardButton()).toBeNull();
    expect(
      screen.queryByText(/이 화면에서는 결과를 확인할 수 없어요/)
    ).toBeNull();

    await search(user);
    await waitFor(() => expect(discardButton()).not.toBeNull());
    expect(mockRecordHandover).toHaveBeenCalledTimes(1);

    await user.click(
      screen.getByRole('button', { name: '보관한 기록 버리기' })
    );
    expect(
      window.sessionStorage.getItem(
        `consignment-record-outcome:${HOLDER.id}:handover`
      )
    ).toBeNull();
    expect(
      window.sessionStorage.getItem(
        `consignment-record-outcome:${OTHER_HOLDER.id}:handover`
      )
    ).not.toBeNull();
  });

  it('다른 화주를 보는 사이 늦게 온 불일치(409)도 원래 화주를 다시 조회하면 버릴 수 있다', async () => {
    const user = userEvent.setup();
    keepPendingForBothHolders();
    let fail: (e: Error) => void = () => undefined;
    mockRecordHandover.mockImplementationOnce(
      () =>
        new Promise((_, reject) => {
          fail = reject;
        })
    );
    renderScreen();
    await search(user);
    await user.click(
      await screen.findByRole('button', { name: '같은 내용으로 다시 확인' })
    );
    await waitFor(() => expect(mockRecordHandover).toHaveBeenCalledTimes(1));

    await searchOther(user);
    await act(async () => fail(MISMATCH));
    expect(discardButton()).toBeNull();

    await search(user);
    await waitFor(() => expect(discardButton()).not.toBeNull());
    expect(mockRecordHandover).toHaveBeenCalledTimes(1);
  });

  it('알린 번호가 무효인 상자는 무효 알림을 기록하고, 이미 알린 상자는 그 기록을 보인다', async () => {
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
            handover: { state: 'handed_number_invalid', lastOld: OLD_RECORD },
          },
          {
            ...base.shipments[0],
            shipmentId: 'cccccccc-0000-4000-8000-000000000003',
            orderNos: ['ORD-3'],
            handoverDispatchAttemptId: null,
            attention: 'no_current_number',
            handover: {
              state: 'revoked',
              last: { ...OLD_RECORD, kind: 'revoke', method: 'email' },
            },
          },
        ],
      })
    );
    mockRecordRevocation.mockResolvedValue({
      revoked: 1,
      revokedAt: '2026-01-06T05:00:00.000Z',
      previouslyRevoked: [],
    });
    renderScreen();
    await search(user);

    expect(await screen.findByText('알린 번호 무효')).toBeTruthy();
    expect(screen.getByText('무효 알림함')).toBeTruthy();
    expect(
      screen.getByText(/김담당 · .* · 이메일 · 100000000001 무효 알림/)
    ).toBeTruthy();

    // 서버는 이 상자에서 알렸던 옛 번호 전부에 남긴다 — 화면도 전부라고 말한다
    expect(
      screen.getByText(/알렸던 옛 번호는 전부 지금 무효예요/)
    ).toBeTruthy();
    // 무효 알림 기록은 알린 번호가 무효인 상자에만 있다
    expect(
      screen.getAllByRole('button', { name: '무효 알림 기록' })
    ).toHaveLength(1);
    await user.selectOptions(screen.getByLabelText('알린 수단'), 'phone');
    await user.click(screen.getByRole('button', { name: '무효 알림 기록' }));
    await waitFor(() =>
      expect(mockRecordRevocation.mock.calls[0][0]).toEqual({
        holderId: HOLDER.id,
        shipmentIds: [base.shipments[0].shipmentId],
        method: 'phone',
      })
    );
    expect(typeof mockRecordRevocation.mock.calls[0][1]).toBe('string');
  });
});
