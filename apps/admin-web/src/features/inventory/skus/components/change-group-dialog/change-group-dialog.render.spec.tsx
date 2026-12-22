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
jest.mock('@/components/common/form/form-select', () => ({
  FormSelect: ({
    value,
    onValueChange,
    options,
  }: {
    value: string;
    onValueChange: (value: string) => void;
    options: { value: string; label: string }[];
  }) => (
    <select
      aria-label="SKU 그룹"
      value={value}
      onChange={(e) => onValueChange(e.target.value)}
    >
      {options.map((option) => (
        <option key={option.value} value={option.value}>
          {option.label}
        </option>
      ))}
    </select>
  ),
}));

const removeSku = jest.mocked(skuGroupsClient.removeSkuFromGroup);
const groups = jest.mocked(skuGroupsClient.getSkuGroups);
const onOpenChange = jest.fn();

const ui = () => (
  <QueryClientProvider client={new QueryClient()}>
    <ChangeGroupDialog
      sku={skuDetail({ id: 'y', groupId: 'g-a' })}
      open
      onOpenChange={onOpenChange}
    />
  </QueryClientProvider>
);

beforeEach(() => {
  jest.resetAllMocks();
  groups.mockImplementation(async () => []);
  removeSku.mockImplementation(async () => {});
});

afterEach(cleanup);

it('그룹 없음으로 바꿀 때 지금 그룹 id 를 함께 보낸다', async () => {
  render(ui());

  await userEvent.selectOptions(screen.getByLabelText('SKU 그룹'), '');
  await userEvent.click(screen.getByRole('button', { name: '저장' }));

  await waitFor(() => expect(toast.success).toHaveBeenCalledTimes(1));
  expect(removeSku).toHaveBeenCalledWith('y', 'g-a');
});

it('그 사이 다른 상품으로 옮겨졌으면 빼지 않았다고 알린다', async () => {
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
  render(ui());

  await userEvent.selectOptions(screen.getByLabelText('SKU 그룹'), '');
  await userEvent.click(screen.getByRole('button', { name: '저장' }));

  await waitFor(() =>
    expect(toast.error).toHaveBeenCalledWith('이미 다른 상품으로 옮겨졌어요')
  );
  expect(toast.success).not.toHaveBeenCalled();
});
