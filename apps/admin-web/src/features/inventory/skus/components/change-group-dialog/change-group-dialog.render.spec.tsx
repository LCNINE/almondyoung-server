/**
 * @jest-environment jsdom
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { toast } from 'sonner';
import { CustomError } from '@/lib/api/customError';
import { skuGroupsClient } from '@/lib/api/domains/inventory/sku-groups.client';
import { skuDetail } from '@/features/inventory/status/utils/__fixtures__/stock';
import { ChangeGroupDialog } from '.';

class NoopResizeObserver {
  observe() {}

  unobserve() {}

  disconnect() {}
}

globalThis.ResizeObserver = NoopResizeObserver;
Element.prototype.scrollIntoView = jest.fn();

jest.mock('@/lib/api/domains/inventory/sku-groups.client', () => ({
  skuGroupsClient: {
    getSkuGroups: jest.fn(),
    addSkuToGroup: jest.fn(),
    removeSkuFromGroup: jest.fn(),
  },
}));
jest.mock('sonner', () => ({
  toast: { error: jest.fn(), success: jest.fn() },
}));

const removeSku = jest.mocked(skuGroupsClient.removeSkuFromGroup);
const addSku = jest.mocked(skuGroupsClient.addSkuToGroup);
const groups = jest.mocked(skuGroupsClient.getSkuGroups);
const onOpenChange = jest.fn();
const group = (id: string, name: string) => ({
  id,
  name,
  code: id,
  description: null,
  memberCount: 1,
  createdAt: '2026-12-01T00:00:00Z',
  updatedAt: '2026-12-01T00:00:00Z',
});

const ui = (groupId: string | null) => (
  <QueryClientProvider client={new QueryClient()}>
    <ChangeGroupDialog
      sku={skuDetail({ id: 'y', groupId })}
      open
      onOpenChange={onOpenChange}
    />
  </QueryClientProvider>
);

const pickNoGroup = async () => {
  await userEvent.click(screen.getByRole('combobox', { name: 'SKU 그룹' }));
  await userEvent.click(screen.getByRole('option', { name: '그룹 없음' }));
};

beforeEach(() => {
  jest.resetAllMocks();
  groups.mockImplementation(async () => [
    group('g-a', '브러쉬'),
    group('g-b', '펜슬'),
  ]);
  removeSku.mockImplementation(async () => {});
});

afterEach(cleanup);

it('그룹 없음을 골라 저장하면 처음 그룹 id 를 함께 보낸다', async () => {
  render(ui('g-a'));
  await screen.findByText('브러쉬');

  await pickNoGroup();
  expect(
    screen.getByRole('combobox', { name: 'SKU 그룹' }).textContent
  ).toContain('그룹 없음');
  await userEvent.click(screen.getByRole('button', { name: '저장' }));

  await waitFor(() => expect(toast.success).toHaveBeenCalledTimes(1));
  expect(removeSku).toHaveBeenCalledWith('y', 'g-a');
});

it('그 사이 다른 상품으로 옮겨졌으면 빼지 않았다고 알리고 창을 닫는다', async () => {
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
  render(ui('g-a'));
  await screen.findByText('브러쉬');

  await pickNoGroup();
  await userEvent.click(screen.getByRole('button', { name: '저장' }));

  await waitFor(() =>
    expect(toast.error).toHaveBeenCalledWith('이미 다른 상품으로 옮겨졌어요')
  );
  expect(toast.success).not.toHaveBeenCalled();
  expect(onOpenChange).toHaveBeenCalledWith(false);
});

it('처음 값에서 바꾸지 않으면 저장할 수 없다', async () => {
  render(ui(null));

  await pickNoGroup();

  expect(
    screen.getByRole<HTMLButtonElement>('button', { name: '저장' }).disabled
  ).toBe(true);
  expect(removeSku).not.toHaveBeenCalled();
  expect(addSku).not.toHaveBeenCalled();
});
