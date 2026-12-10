/** @jest-environment jsdom */
import {
  fireEvent,
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { toast } from 'sonner';
import type {
  ScanRejection,
  BatchClaimState,
  EligibleShipmentV2,
  OutboundBatchV2,
  OutboundBatchWorkItemV2,
} from '@/lib/types/dto/fulfillment';
import { BatchDetailDrawer } from '.';

const mockPickingHandoff = jest.fn();
const mockPackerHandoff = jest.fn();
const mockRefetch = jest.fn();
const mockExclude = jest.fn();
let mockBatchAt = 2;
let mockBatch: OutboundBatchV2 | undefined;
let mockBatchError: unknown = null;
let mockKey = 0;
let mockCanHandoff = true;
let mockCanReadAccounts = true;
let mockEligible: EligibleShipmentV2[] = [];
const mockEligibleEnabled: boolean[] = [];
const mockEligibleSnapshots: Array<number | undefined> = [];
let mockEligiblePending = false;

function mockMutation() {
  return Object.assign(() => ({ mutateAsync: jest.fn(), isPending: false }), {
    permission: ['fulfillment.warehouse.operate'],
  });
}
function mockHandoffMutation(run: () => jest.Mock) {
  return Object.assign(
    () => ({
      mutateAsync: (...args: unknown[]) => run()(...args),
      isPending: false,
    }),
    {
      permission: {
        allOf: [
          ['fulfillment.warehouse.operate'],
          ['fulfillment.work.supervise'],
        ],
      },
    }
  );
}

jest.mock('@/lib/services/orders', () => ({
  ...jest.requireActual('@/lib/api/server-error'),
  createIdempotentCommand: (data: unknown) => ({
    data,
    idempotencyKey: `key-${++mockKey}`,
  }),
  useOutboundBatchV2: () => ({
    data: mockBatch,
    isLoading: false,
    error: mockBatchError,
    dataUpdatedAt: mockBatchAt,
    refetch: mockRefetch,
  }),
  useFollowBatchScanRejections: () => undefined,
  useOutboundBatchEligibleShipments: (
    _id: string,
    options?: { enabled?: boolean; snapshotAt?: number }
  ) => {
    mockEligibleEnabled.push(options?.enabled ?? true);
    mockEligibleSnapshots.push(options?.snapshotAt);
    return {
      data: mockEligiblePending ? undefined : mockEligible,
      isPending: mockEligiblePending,
    };
  },
  useAddShipmentToBatch: mockMutation(),
  useExcludeShipmentFromBatch: Object.assign(
    () => ({
      mutateAsync: (...args: unknown[]) => mockExclude(...args),
      isPending: false,
    }),
    { permission: ['fulfillment.warehouse.operate'] }
  ),
  useClaimBatchPicker: mockMutation(),
  useClaimBatchPacker: mockMutation(),
  useHandoffBatchWorkItem: mockHandoffMutation(() => mockPackerHandoff),
  usePickingHandoff: mockHandoffMutation(() => mockPickingHandoff),
}));

jest.mock('@/hooks/use-permission', () => ({
  usePermissionCheck: () => ({
    canRun: (action: { permission: unknown }) =>
      typeof action.permission === 'object' &&
      action.permission !== null &&
      'allOf' in action.permission
        ? mockCanHandoff
        : true,
  }),
  useCan: () => ({ status: 'ready', allowed: mockCanReadAccounts }),
}));

const STAFF = [
  {
    id: 'worker-a',
    username: '김하나',
    loginId: 'kim1',
    holdsPermission: true,
  },
  {
    id: 'worker-b',
    username: '이두리',
    loginId: 'lee2',
    holdsPermission: true,
  },
  {
    id: 'office-c',
    username: '박사무',
    loginId: 'park3',
    holdsPermission: false,
  },
];

const mockStaffQueries: Array<Record<string, unknown>> = [];
let mockStaffPending = false;

jest.mock('@/lib/services/users/queries', () => ({
  STAFF_CANDIDATE_LIMIT: 1000,
  useAdminUsers: (query: Record<string, unknown>) => {
    mockStaffQueries.push(query);
    if (mockStaffPending) {
      return {
        data: undefined,
        isPending: true,
        isError: false,
        isPlaceholderData: false,
      };
    }
    return {
      data: mockCanReadAccounts ? { data: STAFF } : undefined,
      isPending: false,
      isError: false,
      isPlaceholderData: false,
    };
  },
  useAdminUsersByIds: () => ({
    data: mockCanReadAccounts ? { data: STAFF } : undefined,
  }),
}));

jest.mock('sonner', () => ({
  toast: { success: jest.fn(), error: jest.fn() },
}));

// cmdk 가 목록 크기를 재는 데 쓰는 브라우저 API — jsdom 에는 없다
class NoopResizeObserver {
  observe() {}

  unobserve() {}

  disconnect() {}
}
globalThis.ResizeObserver = NoopResizeObserver;
Element.prototype.scrollIntoView = () => undefined;

const claim = (over: Partial<BatchClaimState> = {}): BatchClaimState => ({
  state: 'unclaimed',
  workerId: null,
  claimedAt: null,
  releasedAt: null,
  leaseExpiresAt: null,
  ...over,
});

const workItem = (
  over: Partial<OutboundBatchWorkItemV2>
): OutboundBatchWorkItemV2 => ({
  id: 'item-1',
  batchId: 'batch-1',
  shipmentId: 'ship-1',
  status: 'queued',
  leaseVersion: 3,
  pickerId: null,
  pickerClaimedAt: null,
  pickerReleasedAt: null,
  packerId: null,
  packerClaimedAt: null,
  packerReleasedAt: null,
  handedOffAt: null,
  completedAt: null,
  leaseExpiresAt: null,
  exclusionReason: null,
  recoveryReason: null,
  waitingOperationId: null,
  pickerClaim: claim(),
  packerClaim: claim(),
  displayOrderNo: 'A-1',
  itemSummary: '상품',
  ...over,
});

const batchWith = (
  workItems: OutboundBatchWorkItemV2[],
  sessionId: string | null = 'session-1'
): OutboundBatchV2 =>
  ({
    id: 'batch-1',
    batchNumber: 'OB-1',
    name: '배치',
    warehouseId: 'wh-1',
    pickingMethod: 'individual',
    cartCapacity: null,
    status: 'picking',
    totalItems: workItems.length,
    totalQty: workItems.length,
    workItems,
    picking: null,
    inventorySession: sessionId
      ? {
          id: sessionId,
          status: 'active',
          version: 1,
          handedInQty: 0,
          settledQty: 0,
          returnedQty: 0,
          shortageQty: 0,
          balances: [],
        }
      : null,
    toteAssignments: [],
  }) as OutboundBatchV2;

const picking = workItem({
  status: 'picking',
  pickerClaim: claim({ state: 'active', workerId: 'worker-a' }),
});

const renderDrawer = () =>
  render(
    <BatchDetailDrawer batchId="batch-1" open onOpenChange={() => undefined} />
  );

const openAddPanel = async () => {
  await userEvent.click(screen.getByRole('button', { name: '상자 추가' }));
};

/** 넘기기·빼기는 줄의 ⋯ 메뉴 안에 있다 */
const openRowMenu = (row: HTMLElement = document.body) =>
  fireEvent.click(within(row).getByRole('button', { name: '더 할 일' }));

const openHandoff = async (button: string) => {
  const user = userEvent.setup();
  renderDrawer();
  openRowMenu();
  await user.click(screen.getByRole('button', { name: button }));
  return { user, dialog: await screen.findByRole('dialog', { name: button }) };
};

beforeEach(() => {
  mockPickingHandoff.mockReset().mockResolvedValue({});
  mockPackerHandoff.mockReset().mockResolvedValue({});
  mockRefetch.mockReset().mockResolvedValue({});
  mockExclude.mockReset().mockResolvedValue({});
  mockBatchAt = 2;
  mockBatchError = null;
  jest.mocked(toast.success).mockClear();
  jest.mocked(toast.error).mockClear();
  mockKey = 0;
  mockStaffQueries.length = 0;
  mockStaffPending = false;
  mockCanHandoff = true;
  mockCanReadAccounts = true;
  mockBatch = batchWith([picking]);
  mockEligible = [];
  mockEligibleEnabled.length = 0;
  mockEligibleSnapshots.length = 0;
  mockEligiblePending = false;
});

it('맡은 작업자를 이름으로 보이고, 시간이 지났으면 이름 옆에 적는다', () => {
  mockBatch = batchWith([
    picking,
    workItem({
      id: 'item-2',
      status: 'packing',
      pickerClaim: claim({ state: 'released', workerId: 'worker-a' }),
      packerClaim: claim({ state: 'expired', workerId: 'worker-b' }),
    }),
  ]);
  renderDrawer();
  const rows = screen.getAllByRole('row');

  expect(within(rows[1]).getByText('김하나')).toBeTruthy();
  expect(within(rows[2]).getByText('김하나')).toBeTruthy();
  expect(within(rows[2]).getByText('이두리')).toBeTruthy();
  expect(within(rows[2]).getByText('응답 없음')).toBeTruthy();
  expect(within(rows[2]).queryByText(/놓음|시간 지남/)).toBeNull();
});

it('직원 목록을 볼 수 없으면 맡은 상태만 보인다', () => {
  mockCanReadAccounts = false;
  renderDrawer();

  expect(screen.getByText('맡음')).toBeTruthy();
});

it('넘길 작업자와 사유 칸은 넘기기를 누르기 전에는 없다', () => {
  renderDrawer();

  expect(screen.queryByLabelText('사유')).toBeNull();
  expect(screen.queryByText('넘겨받을 작업자 ID')).toBeNull();
});

it('피킹 중인 상자는 피킹을 이름으로 찾은 작업자에게 넘긴다', async () => {
  const { user, dialog } = await openHandoff('피킹 넘기기');

  expect(within(dialog).getByText('김하나')).toBeTruthy();
  await user.type(
    within(dialog).getByPlaceholderText('이름이나 아이디로 찾기'),
    '두리'
  );
  await user.click(within(dialog).getByText('이두리'));
  await user.click(
    within(dialog).getByRole('button', { name: '이두리 (lee2)에게 넘기기' })
  );

  await waitFor(() =>
    expect(mockPickingHandoff).toHaveBeenCalledWith({
      data: {
        batchId: 'batch-1',
        sessionId: 'session-1',
        workItemId: 'item-1',
        shipmentId: 'ship-1',
        targetWorkerId: 'worker-b',
        expectedLeaseVersion: 3,
        reason: '근무 교대',
      },
      idempotencyKey: 'key-1',
    })
  );
  expect(toast.success).toHaveBeenCalledWith(
    '이두리 (lee2)에게 피킹을 넘겼어요.'
  );
  await waitFor(() =>
    expect(screen.queryByRole('dialog', { name: '피킹 넘기기' })).toBeNull()
  );
  expect(mockPackerHandoff).not.toHaveBeenCalled();
});

it('검수 중인 상자는 포장 담당을 넘긴다', async () => {
  mockBatch = batchWith([
    workItem({
      status: 'packing',
      packerClaim: claim({ state: 'active', workerId: 'worker-b' }),
    }),
  ]);
  const { user, dialog } = await openHandoff('포장 넘기기');

  await user.type(
    within(dialog).getByPlaceholderText('이름이나 아이디로 찾기'),
    'kim'
  );
  await user.click(within(dialog).getByText('김하나'));
  await user.click(
    within(dialog).getByRole('button', { name: '김하나 (kim1)에게 넘기기' })
  );

  await waitFor(() =>
    expect(mockPackerHandoff).toHaveBeenCalledWith({
      batchId: 'batch-1',
      workItemId: 'item-1',
      data: {
        expectedLeaseVersion: 3,
        claimType: 'packer',
        targetWorkerId: 'worker-a',
        reason: '근무 교대',
      },
      idempotencyKey: 'key-1',
    })
  );
  expect(screen.queryByRole('button', { name: '피킹 넘기기' })).toBeNull();
});

it('받을 사람 후보에는 지금 담당자와 현장 작업 권한이 없는 직원이 없다', async () => {
  const { dialog } = await openHandoff('피킹 넘기기');
  const options = within(dialog).getAllByRole('option');

  expect(options.map((option) => option.textContent)).toEqual([
    '이두리 (lee2)',
  ]);
});

it('넘기기가 거절되면 창을 그대로 두고, 다른 사람을 고르면 새 명령으로 보낸다', async () => {
  mockPickingHandoff.mockRejectedValueOnce({
    message: 'Worker already owns active picker work item',
    statusCode: 409,
    response: {
      statusCode: 409,
      code: 'WORKER_ACTIVE_CLAIM_EXISTS',
      message: 'Worker already owns active picker work item',
    },
  });
  mockBatch = batchWith([
    workItem({
      status: 'picking',
      pickerClaim: claim({ state: 'active', workerId: 'office-c' }),
    }),
  ]);
  const { user, dialog } = await openHandoff('피킹 넘기기');

  await user.click(within(dialog).getByText('이두리'));
  await user.click(
    within(dialog).getByRole('button', { name: '이두리 (lee2)에게 넘기기' })
  );
  await waitFor(() =>
    expect(toast.error).toHaveBeenCalledWith(
      '받을 작업자가 다른 상자를 맡고 있어요. 그 상자를 끝내거나 넘긴 뒤 다시 해 주세요.'
    )
  );
  expect(screen.getByRole('dialog', { name: '피킹 넘기기' })).toBeTruthy();

  await user.click(within(dialog).getByText('김하나'));
  await user.click(
    within(dialog).getByRole('button', { name: '김하나 (kim1)에게 넘기기' })
  );

  await waitFor(() => expect(mockPickingHandoff).toHaveBeenCalledTimes(2));
  expect(mockPickingHandoff.mock.calls[1][0]).toMatchObject({
    data: { targetWorkerId: 'worker-a' },
    idempotencyKey: 'key-2',
  });
});

it('현장 작업 감독 권한이 없으면 넘기기 단추가 없다', () => {
  mockCanHandoff = false;
  mockBatch = batchWith([
    picking,
    workItem({
      id: 'item-2',
      status: 'packing',
      packerClaim: claim({ state: 'active', workerId: 'worker-b' }),
    }),
  ]);
  renderDrawer();

  expect(screen.queryByRole('button', { name: '피킹 넘기기' })).toBeNull();
  expect(screen.queryByRole('button', { name: '포장 넘기기' })).toBeNull();
});

it('직원 목록을 볼 수 없으면 넘기기 창에서 이유를 알려 준다', async () => {
  mockCanReadAccounts = false;
  const { dialog } = await openHandoff('피킹 넘기기');

  expect(
    within(dialog).getByText(
      '회원 조회 권한이 있어야 받을 작업자를 고를 수 있어요.'
    )
  ).toBeTruthy();
  expect(
    (
      within(dialog).getByRole('button', {
        name: '피킹 넘기기',
      }) as HTMLButtonElement
    ).disabled
  ).toBe(true);
});

it('창을 연 뒤 상자 버전이 바뀌어 거절되면, 같은 사람에게 다시 넘길 때 새 버전으로 보낸다', async () => {
  mockPickingHandoff.mockRejectedValueOnce({
    message: 'stale',
    statusCode: 409,
    response: {
      statusCode: 409,
      code: 'PICKING_HANDOFF_STALE',
      message: 'stale',
    },
  });
  mockRefetch.mockImplementation(async () => {
    mockBatch = batchWith([{ ...picking, leaseVersion: 4 }]);
    return {};
  });
  const { user, dialog } = await openHandoff('피킹 넘기기');

  await user.click(within(dialog).getByText('이두리'));
  const send = within(dialog).getByRole('button', {
    name: '이두리 (lee2)에게 넘기기',
  });
  await user.click(send);
  await waitFor(() => expect(toast.error).toHaveBeenCalled());
  await user.click(send);

  await waitFor(() => expect(mockPickingHandoff).toHaveBeenCalledTimes(2));
  expect(mockPickingHandoff.mock.calls[1][0]).toMatchObject({
    data: { expectedLeaseVersion: 4, targetWorkerId: 'worker-b' },
    idempotencyKey: 'key-2',
  });
});

it('넘기기 창을 연 사이 상자가 피킹을 마치면 창을 닫고, 다시 열지 않는다', async () => {
  mockPickingHandoff.mockRejectedValueOnce({
    message: 'not active',
    statusCode: 409,
    response: {
      statusCode: 409,
      code: 'PICKING_HANDOFF_NOT_ACTIVE',
      message: 'not active',
    },
  });
  mockRefetch.mockImplementation(async () => {
    mockBatch = batchWith([{ ...picking, status: 'ready_to_pack' }]);
    return {};
  });
  const user = userEvent.setup();
  const { rerender } = renderDrawer();
  openRowMenu();
  await user.click(screen.getByRole('button', { name: '피킹 넘기기' }));
  const dialog = await screen.findByRole('dialog', { name: '피킹 넘기기' });

  await user.click(within(dialog).getByText('이두리'));
  await user.click(
    within(dialog).getByRole('button', { name: '이두리 (lee2)에게 넘기기' })
  );

  await waitFor(() =>
    expect(screen.queryByRole('dialog', { name: '피킹 넘기기' })).toBeNull()
  );
  expect(toast.error).toHaveBeenCalledWith(
    '피킹 중인 담당자가 없어서 넘길 수 없어요. 목록을 다시 불러왔어요.'
  );

  // 같은 상자가 다시 피킹 중이 돼도 닫힌 창이 저절로 다시 열리지 않는다
  mockBatch = batchWith([{ ...picking, leaseVersion: 5 }]);
  rerender(
    <BatchDetailDrawer batchId="batch-1" open onOpenChange={() => undefined} />
  );
  expect(screen.queryByRole('dialog', { name: '피킹 넘기기' })).toBeNull();
});

it('검색어는 서버에 보내 직원이 많아도 찾게 한다', async () => {
  const { user, dialog } = await openHandoff('피킹 넘기기');

  await user.type(
    within(dialog).getByPlaceholderText('이름이나 아이디로 찾기'),
    'lee2'
  );

  await waitFor(() =>
    expect(mockStaffQueries.at(-1)).toMatchObject({
      audience: 'staff',
      holding: 'fulfillment.warehouse.operate',
      q: 'lee2',
    })
  );
  expect(mockStaffQueries[0].q).toBeUndefined();
});

describe('상자 추가와 재고 작업 안내는 배치 상태를 따른다', () => {
  const candidate: EligibleShipmentV2 = {
    shipmentId: 'ship-9',
    warehouseId: 'wh-1',
    shippingProfileId: 'profile-1',
    manifestVersion: 1,
    reservationVersion: 1,
    recipientHash: 'hash',
    totalItems: 1,
    totalQty: 2,
    waybillId: 'waybill-9',
    trackingNo: '100000000009',
    displayOrderNo: 'B-9',
    itemSummary: '다른 상품',
  };
  const done = workItem({ status: 'completed' });

  beforeEach(() => {
    mockEligible = [candidate];
  });

  it('출고를 마친 배치에는 추가할 상자를 묻지도 보이지도 않고 현장 바구니도 없다', () => {
    mockBatch = {
      ...batchWith([done], null),
      status: 'completed',
      startedAt: '2026-01-02T03:00:00.000Z',
    };
    renderDrawer();

    expect(mockEligibleEnabled).not.toContain(true);
    expect(screen.queryByRole('button', { name: '상자 추가' })).toBeNull();
    expect(screen.queryByRole('button', { name: '추가' })).toBeNull();
    expect(screen.queryByText('B-9')).toBeNull();
    expect(screen.queryByText('현장 바구니')).toBeNull();
    expect(screen.queryByText(/피킹 시작 전/)).toBeNull();
  });

  it('상자가 모두 빠져 취소된 배치도 추가 버튼과 현장 바구니가 없다', () => {
    mockBatch = {
      ...batchWith([workItem({ status: 'excluded' })], null),
      status: 'canceled',
      startedAt: '2026-01-02T03:00:00.000Z',
    };
    renderDrawer();

    expect(mockEligibleEnabled).not.toContain(true);
    expect(screen.queryByRole('button', { name: '상자 추가' })).toBeNull();
    expect(screen.queryByText('현장 바구니')).toBeNull();
  });

  it('재고 작업 복구가 필요한 진행 중 배치는 복구 뒤에 넣으라고 한다', async () => {
    const base = batchWith([picking]);
    mockBatch = {
      ...base,
      startedAt: '2026-01-02T03:00:00.000Z',
      inventorySession: base.inventorySession && {
        ...base.inventorySession,
        status: 'recovery_required',
      },
    };
    renderDrawer();
    await openAddPanel();

    expect(screen.queryByRole('button', { name: '추가' })).toBeNull();
    expect(
      screen.getByText('재고 작업 복구가 끝나야 상자를 더 넣을 수 있어요.')
    ).toBeTruthy();
  });

  it('바구니가 모두 찬 배치는 정원을 알려 주고, 상자가 끝나 바구니가 비면 다시 받는다', async () => {
    const tote = (items: OutboundBatchWorkItemV2[]): OutboundBatchV2 => ({
      ...batchWith(items),
      pickingMethod: 'multi_order',
      cartCapacity: 1,
      startedAt: '2026-01-02T03:00:00.000Z',
    });
    mockBatch = tote([picking]);
    const { unmount } = renderDrawer();
    await openAddPanel();

    expect(mockEligibleEnabled).not.toContain(true);
    expect(screen.queryByRole('button', { name: '추가' })).toBeNull();
    expect(
      screen.getByText('바구니 1개가 모두 차서 상자를 더 넣을 수 없어요.')
    ).toBeTruthy();

    unmount();
    mockBatch = tote([workItem({ status: 'completed' })]);
    renderDrawer();
    await openAddPanel();
    expect(screen.getByRole('button', { name: '추가' })).toBeTruthy();
  });

  it('후보를 받기 전에는 추가할 상자가 없다고 하지 않는다', async () => {
    mockBatch = {
      ...batchWith([picking]),
      startedAt: '2026-01-02T03:00:00.000Z',
    };
    mockEligiblePending = true;
    renderDrawer();
    await openAddPanel();

    expect(screen.getByText('추가할 수 있는 상자를 확인하는 중…')).toBeTruthy();
    expect(screen.queryByText(/추가할 수 있는 상자가 없습니다/)).toBeNull();
  });

  it('후보는 받은 배치 시점을 기준으로 묻고, 배치가 새로 들어오면 그 시점으로 다시 묻는다', () => {
    mockBatch = {
      ...batchWith([picking]),
      startedAt: '2026-01-02T03:00:00.000Z',
    };
    const view = renderDrawer();
    expect(mockEligibleSnapshots.at(-1)).toBe(2);

    mockBatchAt = 5;
    view.rerender(
      <BatchDetailDrawer
        batchId="batch-1"
        open
        onOpenChange={() => undefined}
      />
    );
    expect(mockEligibleSnapshots.at(-1)).toBe(5);
  });

  it('이미 이 배치에 들어간 상자는 후보로 보이지 않는다', async () => {
    mockBatch = {
      ...batchWith([picking, workItem({ id: 'item-9', shipmentId: 'ship-9' })]),
      startedAt: '2026-01-02T03:00:00.000Z',
    };
    renderDrawer();
    await openAddPanel();

    expect(screen.queryByRole('button', { name: '추가' })).toBeNull();
    expect(screen.getByText(/추가할 수 있는 상자가 없습니다/)).toBeTruthy();
  });

  it('피킹 중인 배치는 상자 추가를 누르면 후보와 추가 버튼을 보인다', async () => {
    mockBatch = {
      ...batchWith([picking]),
      startedAt: '2026-01-02T03:00:00.000Z',
    };
    renderDrawer();
    expect(screen.queryByText('B-9')).toBeNull();
    await openAddPanel();

    expect(mockEligibleEnabled).toContain(true);
    expect(screen.getByText('B-9')).toBeTruthy();
    expect(screen.getByRole('button', { name: '추가' })).toBeTruthy();
  });

  it('시작 전 배치는 후보를 보이고 머리 줄에 피킹 시작 전이라고 한다', async () => {
    mockBatch = {
      ...batchWith([workItem({})], null),
      status: 'created',
    };
    renderDrawer();
    await openAddPanel();

    expect(screen.getByRole('button', { name: '추가' })).toBeTruthy();
    expect(screen.getByText(/피킹 시작 전/)).toBeTruthy();
    expect(screen.queryByText('현장 바구니')).toBeNull();
  });
});

describe('배치 상세 머리·단계 칸·상자 표·현장 바구니', () => {
  it('제목은 배치 이름이고 영어 구역과 피킹 설명 문장이 없다', () => {
    mockBatch = {
      ...batchWith([picking]),
      name: '12/08 개별피킹 14:02:11',
      warehouse: { id: 'wh-1', name: '부천 물류창고', supportedPickingStrategies: ['discrete'] },
      startedAt: '2026-01-02T03:00:00.000Z',
    };
    renderDrawer();

    expect(screen.getByRole('heading', { name: '12/08 개별피킹 14:02:11' })).toBeTruthy();
    expect(screen.getByText(/부천 물류창고 · 개별 피킹/)).toBeTruthy();
    expect(screen.queryByText(/V2 배치/)).toBeNull();
    expect(screen.queryByText(/전략은 방식에서/)).toBeNull();
    expect(screen.queryByText(/Custody|session|TOTE/)).toBeNull();
  });

  it('상자 표는 주문번호·상품·수량·송장번호를 칸으로 나누고 할 작업이 없으면 - 를 둔다', () => {
    mockBatch = batchWith([
      workItem({ status: 'completed', totalQty: 3, trackingNo: '5807-2214-3301' }),
    ]);
    renderDrawer();

    expect(
      screen.getAllByRole('columnheader').map((cell) => cell.textContent)
    ).toEqual(['주문번호', '상품', '수량', '송장번호', '상태', '피킹', '포장', '작업']);
    const row = screen.getAllByRole('row')[1];
    expect(within(row).getByText('3')).toBeTruthy();
    expect(within(row).getByText('5807-2214-3301')).toBeTruthy();
    expect(within(row).getAllByRole('cell').at(-1)?.textContent).toBe('-');
    expect(screen.queryByText('끝난 상자라 할 작업이 없어요')).toBeNull();
  });

  it('손봐야 할 상자가 위로 오게 복구 필요·피킹 중·대기·완료·빠짐 순으로 줄을 세운다', () => {
    mockBatch = batchWith([
      workItem({ id: 'a', status: 'completed', displayOrderNo: 'A-1' }),
      workItem({ id: 'b', status: 'excluded', exclusionReason: '잘못 넣음', displayOrderNo: 'A-2' }),
      workItem({ id: 'c', status: 'queued', displayOrderNo: 'A-3' }),
      workItem({ id: 'd', status: 'picking', displayOrderNo: 'A-4' }),
      workItem({ id: 'e', status: 'short_pick_recovery', recoveryReason: '재고 모자람', displayOrderNo: 'A-5' }),
    ]);
    renderDrawer();

    expect(
      screen.getAllByRole('row').slice(1).map((row) => within(row).getAllByRole('cell')[0].textContent)
    ).toEqual(['A-5', 'A-4', 'A-3', 'A-1', 'A-2']);
  });

  it('단계 칸을 누르면 그 상태 상자만 남는다', async () => {
    mockBatch = batchWith([
      picking,
      workItem({ id: 'item-2', shipmentId: 'ship-2', displayOrderNo: 'A-2', status: 'excluded', exclusionReason: '잘못 넣은 상자' }),
    ]);
    renderDrawer();

    expect(screen.getByRole('button', { name: '전체 2' })).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: '빠짐 1' }));
    expect(screen.getAllByRole('row')).toHaveLength(2);
    expect(within(screen.getAllByRole('row')[1]).getByText('A-2')).toBeTruthy();
  });

  it('배치가 바뀌면 단계 칸 선택과 상자 추가 펼침을 처음으로 돌린다', async () => {
    mockBatch = batchWith([picking]);
    const view = renderDrawer();
    await userEvent.click(screen.getByRole('button', { name: '빠짐 0' }));
    await openAddPanel();

    view.rerender(
      <BatchDetailDrawer batchId="batch-2" open onOpenChange={() => undefined} />
    );
    expect(screen.getByRole('button', { name: '전체 1' }).getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByRole('button', { name: '상자 추가' }).getAttribute('aria-expanded')).toBe('false');
  });

  it('재고 작업이 없어도 풀리지 않은 바구니가 있으면 현장 바구니에 보인다', () => {
    mockBatch = {
      ...batchWith([picking], null),
      toteAssignments: [
        { id: 't-1', toteId: 'tote-1', toteBarcode: 'T-0103', shipmentId: 'ship-1', toteStatus: 'assigned', assignedBy: 'worker-a', assignedAt: '2026-01-02T03:00:00.000Z', releasedAt: null },
      ],
    };
    renderDrawer();

    expect(screen.getByText('현장 바구니')).toBeTruthy();
    expect(screen.getByText('T-0103')).toBeTruthy();
    expect(screen.queryByText(/꺼낸 수량/)).toBeNull();
  });

  it('진행 중인 재고 작업이 있으면 현장 바구니에 수량과 풀리지 않은 바구니를 보인다', () => {
    const base = batchWith([picking]);
    mockBatch = {
      ...base,
      startedAt: '2026-01-02T03:00:00.000Z',
      inventorySession: base.inventorySession && {
        ...base.inventorySession,
        handedInQty: 18,
        settledQty: 7,
        returnedQty: 1,
        shortageQty: 0,
      },
      toteAssignments: [
        { id: 't-1', toteId: 'tote-1', toteBarcode: 'T-0103', shipmentId: 'ship-1', toteStatus: 'assigned', assignedBy: 'worker-a', assignedAt: '2026-01-02T03:00:00.000Z', releasedAt: null },
        { id: 't-2', toteId: 'tote-2', toteBarcode: 'T-0999', shipmentId: 'ship-1', toteStatus: 'released', assignedBy: 'worker-a', assignedAt: '2026-01-02T03:00:00.000Z', releasedAt: '2026-01-02T04:00:00.000Z' },
      ],
    };
    renderDrawer();

    expect(screen.getByText('현장 바구니')).toBeTruthy();
    expect(screen.getByText('꺼낸 수량 18 · 포장 끝 7 · 되돌림 1 · 부족 0')).toBeTruthy();
    expect(screen.getByText('T-0103')).toBeTruthy();
    expect(screen.queryByText('T-0999')).toBeNull();
  });
});

describe('취소를 기다리는 상자', () => {
  const pendingCancellation = {
    operationId: 'op-1',
    lines: [
      {
        shipmentLineId: 'line-1',
        salesOrderLineId: 'sol-1',
        skuName: '상품 A',
        qty: 1,
      },
    ],
  };

  it('취소 대기를 보이고 현장에서 빼는 방법을 알려 준다', () => {
    mockBatch = batchWith([
      { ...picking, waitingOperationId: 'op-1', pendingCancellation },
    ]);
    renderDrawer();
    const row = screen.getAllByRole('row')[1];

    expect(within(row).getByText('취소 대기')).toBeTruthy();
    expect(
      within(row).getByText(/상품 A 1개 취소 — 현장에서 빼야 끝나요/)
    ).toBeTruthy();
  });

  it('빼는 중이면 되돌림 바구니에 넣으면 끝난다고 알려 준다', () => {
    mockBatch = batchWith([
      workItem({
        status: 'withdrawing',
        waitingOperationId: 'op-1',
        pendingCancellation,
      }),
    ]);
    renderDrawer();

    expect(
      screen.getByText(/빼는 중이에요\. .*되돌림 바구니에 넣으면 끝나요/)
    ).toBeTruthy();
  });

  it('피킹 중이어도 맡기·넘기기 없이 «배치에서 빼기»만 주 단추로 둔다', () => {
    mockBatch = batchWith([
      { ...picking, waitingOperationId: 'op-1', pendingCancellation },
    ]);
    renderDrawer();
    const row = screen.getAllByRole('row')[1];

    expect(
      within(row).queryByRole('button', { name: '내가 피킹 맡기' })
    ).toBeNull();
    expect(
      within(row).queryByRole('button', { name: '피킹 넘기기' })
    ).toBeNull();
    const exclude = within(row).getByRole('button', { name: '배치에서 빼기' });
    expect(exclude.className).toContain('bg-[#1c84c6]');
  });

  it('검수 중이어도 포장 맡기·넘기기를 보이지 않는다', () => {
    mockBatch = batchWith([
      workItem({
        status: 'packing',
        packerClaim: claim({ state: 'active', workerId: 'worker-a' }),
        pendingCancellation,
      }),
    ]);
    renderDrawer();
    const row = screen.getAllByRole('row')[1];

    expect(
      within(row).queryByRole('button', { name: '내가 포장 맡기' })
    ).toBeNull();
    expect(
      within(row).queryByRole('button', { name: '포장 넘기기' })
    ).toBeNull();
    expect(
      within(row).getByRole('button', { name: '배치에서 빼기' })
    ).toBeTruthy();
  });

  it('빼는 중이면 할 작업이 없는 까닭을 말한다', () => {
    mockBatch = batchWith([
      workItem({ status: 'withdrawing', pendingCancellation }),
    ]);
    renderDrawer();
    const row = screen.getAllByRole('row')[1];

    expect(within(row).getByText('빼는 중이라 할 작업이 없어요')).toBeTruthy();
    expect(within(row).queryByRole('button')).toBeNull();
  });

  it('그 밖의 상자는 넘기기와 빨간 글씨 «배치에서 빼기»를 줄의 ⋯ 안에 둔다', () => {
    renderDrawer();
    const row = screen.getAllByRole('row')[1];

    expect(within(row).queryByRole('button', { name: '배치에서 빼기' })).toBeNull();
    openRowMenu(row);
    expect(screen.getByRole('button', { name: '피킹 넘기기' })).toBeTruthy();
    expect(
      screen.getByRole('button', { name: '배치에서 빼기' }).className
    ).toContain('text-red-600');
  });

  it.each([
    ['취소를 기다리는 상자', pendingCancellation, '부분 취소로 뺌'],
    ['그 밖의 상자', null, '잘못 넣은 상자'],
  ])('%s를 빼면 사유를 그에 맞게 남긴다', async (_, pending, reason) => {
    mockBatch = batchWith([{ ...picking, pendingCancellation: pending }]);
    const user = userEvent.setup();
    renderDrawer();

    if (!pending) openRowMenu();
    await user.click(screen.getByRole('button', { name: '배치에서 빼기' }));
    await user.click(screen.getByRole('button', { name: '빼기' }));

    await waitFor(() => expect(mockExclude).toHaveBeenCalledTimes(1));
    expect(mockExclude.mock.calls[0][0]).toMatchObject({ reason });
  });
});

describe('물류앱에서 막힌 상자', () => {
  const rejection = (over: Partial<ScanRejection> = {}): ScanRejection => ({
    shipmentId: 'ship-1',
    workItemId: 'item-1',
    code: 'SHIPMENT_TOTE_NOT_RELEASED',
    reasonCode: null,
    message: '바구니 배정이 남아 있어 출고하지 못했어요.',
    action: 'release_tote',
    route: 'simple_scan',
    barcode: '880000000001',
    skuName: '상품 A',
    quantity: 2,
    actorId: 'worker-b',
    rejectedAt: '2026-01-02T03:04:05.000Z',
    ...over,
  });

  it('사유 문장·찍은 상품·작업자를 그 상자 줄에 보이고, 바구니면 남은 바구니를 가리킨다', () => {
    mockBatch = {
      ...batchWith([{ ...picking, scanRejection: rejection() }]),
      toteAssignments: [
        {
          id: 'ta-1',
          toteId: 'tote-1',
          toteBarcode: 'TOTE-7',
          shipmentId: 'ship-1',
          toteStatus: 'in_use',
          assignedBy: 'worker-a',
          assignedAt: '2026-01-02T00:00:00.000Z',
          releasedAt: null,
        },
      ],
    };
    renderDrawer();
    const row = screen.getAllByRole('row')[1];
    const notice = within(row).getByRole('region', { name: '물류앱에서 막힘' });

    expect(
      within(notice).getByText(
        '물류앱에서 막힘 — 바구니 배정이 남아 있어 출고하지 못했어요.'
      )
    ).toBeTruthy();
    expect(
      within(notice).getByText(/출고 검수 스캔 · 상품 A ×2 · .* · 이두리/)
    ).toBeTruthy();
    expect(within(notice).getByText('TOTE-7')).toBeTruthy();
  });

  it('담당 때문이면 이 줄의 넘기기로 보내고, 넘길 수 없으면 상자 상세로 잇는다', () => {
    mockCanHandoff = true;
    mockBatch = batchWith([
      { ...picking, scanRejection: rejection({ action: 'handoff_worker' }) },
    ]);
    const { unmount } = renderDrawer();
    let row = screen.getAllByRole('row')[1];
    expect(
      within(row).getByText(/이 줄의 «넘기기»로 담당을 바꿔 주세요/)
    ).toBeTruthy();
    openRowMenu(row);
    expect(screen.getByRole('button', { name: '피킹 넘기기' })).toBeTruthy();
    unmount();

    mockCanHandoff = false;
    renderDrawer();
    row = screen.getAllByRole('row')[1];
    expect(within(row).queryByText(/이 줄의 «넘기기»/)).toBeNull();
    expect(
      within(row)
        .getByRole('link', { name: '상자 상세에서 확인' })
        .getAttribute('href')
    ).toBe('/order/fulfillments?shipmentId=ship-1');
  });

  it('거절 뒤 담당을 넘겼으면 받은 작업자가 다시 찍기를 기다린다고 보이고 넘기라고 하지 않는다', () => {
    mockCanHandoff = true;
    const handedOffAt = '2026-01-02T04:00:00.000Z';
    mockBatch = batchWith([
      {
        ...picking,
        scanRejection: rejection({
          action: 'handoff_worker',
          message: '다른 작업자가 맡은 상자라 반영하지 못했어요.',
          handedOff: { at: handedOffAt, workerId: 'worker-b' },
        }),
      },
    ]);
    renderDrawer();
    const row = screen.getAllByRole('row')[1];
    const notice = within(row).getByRole('region', {
      name: '작업자가 다시 찍기를 기다림',
    });

    expect(notice.textContent).toContain(
      `작업자가 다시 찍기를 기다려요 — ${new Date(handedOffAt).toLocaleString('ko-KR')}에 이두리에게 넘겼어요`
    );
    expect(notice.textContent).toContain(
      '막혔던 것: 출고 검수 스캔 · 상품 A ×2'
    );
    expect(notice.textContent).toContain(
      '넘겨받은 작업자가 물류앱에서 다시 찍어 반영되면 이 표시는 사라져요.'
    );
    expect(
      within(row).queryByRole('region', { name: '물류앱에서 막힘' })
    ).toBeNull();
    expect(within(row).queryByText(/이 줄의 «넘기기»/)).toBeNull();
  });

  it('송장 때문에 막힌 뒤 새 송장이 발급됐으면 다시 찍기를 기다린다고 보이고 송장을 확인하라고 하지 않는다', () => {
    const issuedAt = '2026-01-02T05:00:00.000Z';
    mockBatch = batchWith([
      {
        ...picking,
        scanRejection: rejection({
          action: 'check_waybill',
          message: '송장이 출고할 수 있는 상태가 아니라 반영하지 못했어요.',
          newWaybill: { issuedAt, trackingNo: '123456789012' },
        }),
      },
    ]);
    renderDrawer();
    const row = screen.getAllByRole('row')[1];
    const notice = within(row).getByRole('region', {
      name: '작업자가 다시 찍기를 기다림',
    });

    expect(notice.textContent).toContain(
      `작업자가 다시 찍기를 기다려요 — ${new Date(issuedAt).toLocaleString('ko-KR')}에 새 송장을 발급했어요 · 123456789012`
    );
    expect(notice.textContent).toContain(
      '막혔던 것: 출고 검수 스캔 · 상품 A ×2'
    );
    expect(within(notice).queryByRole('link')).toBeNull();
    expect(
      within(row).queryByRole('region', { name: '물류앱에서 막힘' })
    ).toBeNull();
  });

  it('담당 때문에 막힌 상자를 넘기면 막힌 작업자를 미리 골라 맨 위에 둔다', async () => {
    mockBatch = batchWith([
      {
        ...picking,
        pickerClaim: claim({ state: 'active', workerId: 'worker-z' }),
        scanRejection: rejection({
          action: 'handoff_worker',
          actorId: 'worker-b',
        }),
      },
    ]);
    const { user, dialog } = await openHandoff('피킹 넘기기');
    const options = within(dialog).getAllByRole('option');

    expect(options[0].textContent).toContain('이두리');
    expect(options[0].textContent).toContain('물류앱에서 막힌 작업자');
    expect(within(dialog).getByText(/받는 사람:/).textContent).toContain(
      '이두리 (lee2)'
    );

    await user.click(
      within(dialog).getByRole('button', { name: '이두리 (lee2)에게 넘기기' })
    );
    await waitFor(() => expect(mockPickingHandoff).toHaveBeenCalledTimes(1));
    expect(mockPickingHandoff.mock.calls[0][0].data).toMatchObject({
      targetWorkerId: 'worker-b',
    });
  });

  it('미리 고른 사람은 검색해도 남고, 다른 사람을 누르면 바뀐다', async () => {
    mockBatch = batchWith([
      {
        ...picking,
        pickerClaim: claim({ state: 'active', workerId: 'worker-z' }),
        scanRejection: rejection({
          action: 'handoff_worker',
          actorId: 'worker-b',
        }),
      },
    ]);
    const { user, dialog } = await openHandoff('피킹 넘기기');
    await user.type(
      within(dialog).getByPlaceholderText('이름이나 아이디로 찾기'),
      'zzz'
    );
    await user.clear(
      within(dialog).getByPlaceholderText('이름이나 아이디로 찾기')
    );

    expect(
      within(dialog).getByRole('button', { name: '이두리 (lee2)에게 넘기기' })
    ).toBeTruthy();

    await user.click(within(dialog).getByText('김하나'));
    expect(
      within(dialog).getByRole('button', { name: '김하나 (kim1)에게 넘기기' })
    ).toBeTruthy();
  });

  it('목록을 불러오는 동안 다른 사람을 찾으면 보이지 않는 막힌 작업자를 고르지 않는다', async () => {
    mockStaffPending = true;
    mockBatch = batchWith([
      {
        ...picking,
        pickerClaim: claim({ state: 'active', workerId: 'worker-z' }),
        scanRejection: rejection({
          action: 'handoff_worker',
          actorId: 'worker-b',
        }),
      },
    ]);
    const { user, dialog } = await openHandoff('피킹 넘기기');
    mockStaffPending = false;
    await user.type(
      within(dialog).getByPlaceholderText('이름이나 아이디로 찾기'),
      '하나'
    );

    expect(await within(dialog).findByText('김하나')).toBeTruthy();
    expect(within(dialog).queryByText('이두리')).toBeNull();
    expect(within(dialog).getByText('받을 작업자를 골라 주세요.')).toBeTruthy();
  });

  it('창을 연 사이 막힘이 풀리면 미리 고른 사람을 거둔다', async () => {
    const blocked = {
      ...picking,
      pickerClaim: claim({ state: 'active', workerId: 'worker-z' }),
      scanRejection: rejection({
        action: 'handoff_worker',
        actorId: 'worker-b',
      }),
    };
    mockBatch = batchWith([blocked]);
    const user = userEvent.setup();
    const view = render(
      <BatchDetailDrawer
        batchId="batch-1"
        open
        onOpenChange={() => undefined}
      />
    );
    openRowMenu();
    await user.click(screen.getByRole('button', { name: '피킹 넘기기' }));
    const dialog = await screen.findByRole('dialog', { name: '피킹 넘기기' });
    expect(
      within(dialog).getByRole('button', { name: '이두리 (lee2)에게 넘기기' })
    ).toBeTruthy();

    mockBatch = batchWith([{ ...blocked, scanRejection: null }]);
    view.rerender(
      <BatchDetailDrawer
        batchId="batch-1"
        open
        onOpenChange={() => undefined}
      />
    );

    expect(within(dialog).getByText('받을 작업자를 골라 주세요.')).toBeTruthy();
  });

  it('이미 넘겼거나 담당 사유가 아니거나 막힌 사람이 지금 담당이면 미리 고르지 않는다', async () => {
    const cases: Array<Partial<ScanRejection>> = [
      {
        action: 'handoff_worker',
        actorId: 'worker-b',
        handedOff: { at: '2026-01-02T04:00:00.000Z', workerId: 'worker-b' },
      },
      { action: 'check_waybill', actorId: 'worker-b' },
      { action: 'handoff_worker', actorId: 'worker-a' },
    ];
    for (const over of cases) {
      mockBatch = batchWith([{ ...picking, scanRejection: rejection(over) }]);
      const { dialog } = await openHandoff('피킹 넘기기');

      expect(
        within(dialog).getByText('받을 작업자를 골라 주세요.')
      ).toBeTruthy();
      expect(within(dialog).queryByText('물류앱에서 막힌 작업자')).toBeNull();
      cleanup();
    }
  });

  it('송장·상자 확인이면 상자 상세로 잇는다', () => {
    mockBatch = batchWith([
      { ...picking, scanRejection: rejection({ action: 'check_waybill' }) },
    ]);
    renderDrawer();

    expect(
      screen
        .getByRole('link', { name: '상자 상세에서 확인' })
        .getAttribute('href')
    ).toBe('/order/fulfillments?shipmentId=ship-1');
  });

  it('풀린 상자(서버가 싣지 않음)와 옛 응답에는 아무것도 보이지 않는다', () => {
    mockBatch = batchWith([
      { ...picking, scanRejection: null },
      workItem({ id: 'item-2', shipmentId: 'ship-2' }),
    ]);
    renderDrawer();

    expect(
      screen.queryByRole('region', { name: '물류앱에서 막힘' })
    ).toBeNull();
  });
});

describe('배치를 불러오지 못하면', () => {
  it('없는 배치면 찾을 수 없다고 하고 목록으로 돌아가게 한다', async () => {
    mockBatch = undefined;
    mockBatchError = { statusCode: 404, message: 'not found' };
    const onOpenChange = jest.fn();
    render(<BatchDetailDrawer batchId="nope" open onOpenChange={onOpenChange} />);

    expect(screen.getByText('배치를 찾을 수 없어요')).toBeTruthy();
    expect(screen.queryByText('배치를 불러오는 중…')).toBeNull();

    await userEvent.click(screen.getByRole('button', { name: '목록으로' }));

    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it('권한이 없으면 권한이 없다고 한다', () => {
    mockBatch = undefined;
    mockBatchError = { statusCode: 403, message: 'forbidden' };
    renderDrawer();

    expect(screen.getByText('이 배치를 볼 권한이 없어요')).toBeTruthy();
  });
});
