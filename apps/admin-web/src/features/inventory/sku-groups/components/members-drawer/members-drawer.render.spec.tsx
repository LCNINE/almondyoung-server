/**
 * @jest-environment jsdom
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { toast } from 'sonner';
import { CustomError } from '@/lib/api/customError';
import { skuGroupsClient } from '@/lib/api/domains/inventory/sku-groups.client';
import { inventoryQueryKeys } from '@/lib/services/inventory';
import type { SkuGroupResponseDto } from '@/lib/types/dto/inventory';
import { MembersDrawer } from '.';

jest.mock('@/lib/api/domains/inventory/sku-groups.client', () => ({
  skuGroupsClient: {
    getSkuGroupMembers: jest.fn(),
    removeSkuFromGroup: jest.fn(),
  },
}));
jest.mock('sonner', () => ({
  toast: { error: jest.fn(), success: jest.fn() },
}));
jest.mock('@/components/auth/can', () => ({
  Can: ({ children }: { children: React.ReactNode }) => children,
}));

const members = jest.mocked(skuGroupsClient.getSkuGroupMembers);
const removeSku = jest.mocked(skuGroupsClient.removeSkuFromGroup);
const membersOf = (ids: string[]) => ({
  groupId: 'g-a',
  groupName: '브러쉬',
  totalMembers: ids.length,
  members: ids.map((id) => ({ id, name: `옵션 ${id}`, code: id })),
});
const groupA: SkuGroupResponseDto = {
  id: 'g-a',
  name: '브러쉬',
  code: 'G1',
  description: null,
  memberCount: 2,
  createdAt: '2026-12-01T00:00:00Z',
  updatedAt: '2026-12-01T00:00:00Z',
};

let client: QueryClient;

const ui = (group: SkuGroupResponseDto | null) => (
  <QueryClientProvider client={client}>
    <MembersDrawer
      group={group}
      open={group !== null}
      onOpenChange={() => {}}
    />
  </QueryClientProvider>
);

beforeEach(() => {
  jest.resetAllMocks();
  client = new QueryClient({
    defaultOptions: { queries: { staleTime: 5 * 60 * 1000 } },
  });
  members.mockImplementation(async () => membersOf(['x', 'y']));
  removeSku.mockImplementation(async () => {});
});

afterEach(cleanup);

it('창을 열 때마다 구성 목록을 서버에서 다시 읽는다', async () => {
  client.setQueryData(
    inventoryQueryKeys.skuGroupMembers('g-a'),
    membersOf(['x', 'y'])
  );
  members.mockImplementation(async () => membersOf(['x']));

  render(ui(groupA));

  await waitFor(() => expect(screen.queryByText('옵션 y')).toBeNull());
  expect(members).toHaveBeenCalledTimes(1);
});

it('옵션을 뺄 때 이 그룹 id 를 함께 보낸다', async () => {
  render(ui(groupA));
  await screen.findByText('옵션 y');

  await userEvent.click(
    screen.getAllByRole('button', { name: '그룹에서 제거' })[1]
  );

  await waitFor(() => expect(toast.success).toHaveBeenCalledTimes(1));
  expect(removeSku).toHaveBeenCalledWith('y', 'g-a');
});

it('이미 다른 상품으로 옮겨진 옵션이면 이유를 알리고 목록을 다시 읽는다', async () => {
  render(ui(groupA));
  await screen.findByText('옵션 y');
  removeSku.mockRejectedValueOnce(
    new CustomError({
      message: '이미 다른 상품으로 옮겨졌어요',
      statusCode: 409,
      response: {
        code: 'SKU_GROUP_MEMBER_MOVED',
        message: '이미 다른 상품으로 옮겨졌어요',
      },
    })
  );
  members.mockImplementation(async () => membersOf(['x']));

  await userEvent.click(
    screen.getAllByRole('button', { name: '그룹에서 제거' })[1]
  );

  await waitFor(() =>
    expect(toast.error).toHaveBeenCalledWith('이미 다른 상품으로 옮겨졌어요')
  );
  expect(toast.success).not.toHaveBeenCalled();
  await waitFor(() => expect(screen.queryByText('옵션 y')).toBeNull());
});
