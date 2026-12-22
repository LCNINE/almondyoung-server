/**
 * @jest-environment jsdom
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { labelQueueClient } from '@/lib/api/domains/inventory/label-queue.client';
import { group, sku } from '../../utils/__fixtures__/stock';
import { AddToQueueDialog } from './add-to-queue-dialog';

jest.mock('@/lib/api/domains/inventory/label-queue.client', () => ({
  labelQueueClient: { add: jest.fn() },
}));

jest.mock('@/hooks/use-permission', () => ({
  usePermissionCheck: () => ({ canRun: () => true }),
  useCanRun: () => ({ status: 'ready', allowed: true }),
}));

const add = jest.mocked(labelQueueClient.add);
const brush = group({ groupName: '브러쉬' });

const send = (count: number) => {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <AddToQueueDialog
        rows={Array.from({ length: count }, (_, index) => ({
          group: brush,
          sku: sku({ skuId: `sku-${index}`, skuName: `옵션${index}` }),
        }))}
        onClose={jest.fn()}
        onDone={jest.fn()}
        onSent={jest.fn()}
      />
    </QueryClientProvider>
  );
  fireEvent.click(screen.getByText(`${count}줄 추가`));
};

it('한 번에 500줄까지 보내고 501줄은 보내지 않는다', async () => {
  add.mockResolvedValue({ added: 500 });
  send(500);
  await waitFor(() => expect(add).toHaveBeenCalledTimes(1));
  expect(add.mock.calls[0]?.[0]).toHaveLength(500);
  cleanup();

  send(501);

  expect(
    screen
      .getByText('한 번에 500줄까지 넣을 수 있어요. 옵션을 나눠 골라 주세요')
      .getAttribute('role')
  ).toBe('alert');
  expect(add).toHaveBeenCalledTimes(1);
});
