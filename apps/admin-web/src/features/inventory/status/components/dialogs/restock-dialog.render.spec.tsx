/**
 * @jest-environment jsdom
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { toast } from 'sonner';
import { CustomError } from '@/lib/api/customError';
import { matchingClient } from '@/lib/api/domains/matching';
import { UNKNOWN_RESULT_MESSAGE } from '@/lib/api/transport-message';
import { group, sku } from '../../utils/__fixtures__/stock';
import { RestockDialog } from './restock-dialog';

jest.mock('@/lib/api/domains/matching', () => ({
  matchingClient: { updateVariantStockPolicy: jest.fn() },
}));
jest.mock('sonner', () => ({
  toast: { error: jest.fn(), success: jest.fn() },
}));

let mockAllowed = true;

jest.mock('@/hooks/use-permission', () => ({
  usePermissionCheck: () => ({ canRun: () => mockAllowed }),
}));

const put = jest.mocked(matchingClient.updateVariantStockPolicy);
const onClose = jest.fn();
const onResult = jest.fn();
const brush = group({ groupName: '브러쉬' });
const white = sku({ skuId: 'a', skuName: '화이트', variantIds: ['v1', 'v2'] });
const black = sku({ skuId: 'b', skuName: '블랙', variantIds: ['v2'] });
const red = sku({ skuId: 'c', skuName: '레드', variantIds: [] });
const saved: Awaited<ReturnType<typeof put>> = {
  variantId: 'v1',
  exists: false,
  matching: null,
  stockPolicy: { preStockSellable: true, alwaysSellableZeroStock: false },
  projection: null,
};

const ui = (skus: (typeof white)[]) => (
  <QueryClientProvider client={client}>
    <RestockDialog
      targets={skus.map((sku) => ({ group: brush, sku }))}
      onClose={onClose}
      onResult={onResult}
    />
  </QueryClientProvider>
);
let client: QueryClient;

const button = (name: string) =>
  screen.getByRole<HTMLButtonElement>('button', { name });
const setDate = () =>
  fireEvent.change(screen.getByLabelText('입고예정일'), {
    target: { value: '2026-12-30' },
  });

beforeEach(() => {
  jest.resetAllMocks();
  client = new QueryClient();
  mockAllowed = true;
  put.mockResolvedValue(saved);
});

afterEach(cleanup);

it('같은 상품을 가리키는 두 옵션은 한 번만 저장하고 연결 안 된 옵션은 건너뛴다', async () => {
  render(ui([white, black, red]));
  expect(button('저장').disabled).toBe(true);
  setDate();
  await userEvent.click(screen.getByLabelText('대략적인 날짜'));
  await userEvent.click(button('저장'));

  await waitFor(() =>
    expect(onResult).toHaveBeenCalledWith(
      {
        done: 2,
        failed: [],
        skipped: [
          {
            name: '브러쉬 · 레드',
            reason: '쇼핑몰 상품에 연결 안 된 옵션이에요',
          },
        ],
      },
      '2026-12-30'
    )
  );
  const body = { restockDate: '2026-12-30', restockApproximate: true };
  expect(put.mock.calls).toEqual([
    ['v1', body],
    ['v2', body],
  ]);
});

it('날짜 지우기는 고른 날짜와 상관없이 비운다', async () => {
  render(ui([black]));
  setDate();
  await userEvent.click(screen.getByLabelText('대략적인 날짜'));
  await userEvent.click(button('날짜 지우기'));

  await waitFor(() =>
    expect(onResult).toHaveBeenCalledWith(
      { done: 1, failed: [], skipped: [] },
      null
    )
  );
  expect(put.mock.calls).toEqual([
    ['v2', { restockDate: null, restockApproximate: false }],
  ]);
});

it('하나가 실패해도 나머지를 저장하고 이유를 남긴다', async () => {
  put
    .mockRejectedValueOnce(
      new CustomError({ message: '날짜가 잘못됐어요', statusCode: 400 })
    )
    .mockRejectedValueOnce(
      new CustomError({ message: UNKNOWN_RESULT_MESSAGE, statusCode: 500 })
    );
  render(ui([white, { ...black, variantIds: ['v3'] }]));
  setDate();
  await userEvent.click(button('저장'));

  await waitFor(() => expect(onResult).toHaveBeenCalled());
  expect(onResult.mock.calls[0][0]).toEqual({
    done: 1,
    failed: [
      { name: '브러쉬 · 화이트', reason: '날짜가 잘못됐어요' },
      {
        name: '브러쉬 · 화이트',
        reason:
          '응답을 받지 못해 저장됐는지 알 수 없어요. 목록의 입고예정일을 확인해 주세요',
      },
    ],
    skipped: [],
  });
});

it('권한이 없으면 저장과 지우기가 꺼진다', () => {
  mockAllowed = false;
  render(ui([black]));
  setDate();

  expect(button('저장').disabled).toBe(true);
  expect(button('날짜 지우기').disabled).toBe(true);
});

const hold = () => {
  let finish = () => {};
  put.mockReturnValueOnce(
    new Promise((resolve) => (finish = () => resolve(saved)))
  );

  return () => act(async () => finish());
};

it('저장하는 동안 권한이 없어지면 남은 것은 보내지 않는다', async () => {
  const finish = hold();
  const { rerender } = render(ui([white]));
  setDate();
  await userEvent.click(button('저장'));
  await waitFor(() => expect(put).toHaveBeenCalledTimes(1));

  mockAllowed = false;
  rerender(ui([white]));
  await finish();

  await waitFor(() =>
    expect(onResult.mock.calls[0]?.[0]).toMatchObject({
      done: 1,
      failed: [{ reason: '권한이 바뀌어 저장하지 않았어요' }],
    })
  );
  expect(put).toHaveBeenCalledTimes(1);
});

it('저장하는 동안 닫을 수 없고 창이 사라지면 남은 것은 보내지 않고 알린다', async () => {
  const finish = hold();
  const { unmount } = render(ui([white, red]));
  setDate();
  await userEvent.dblClick(button('저장'));
  await waitFor(() => expect(put).toHaveBeenCalledTimes(1));

  expect(button('닫기').disabled).toBe(true);
  await userEvent.keyboard('{Escape}');
  expect(onClose).not.toHaveBeenCalled();

  unmount();
  await finish();

  await waitFor(() =>
    expect(toast.error).toHaveBeenCalledWith(
      '입고예정일 설정: 1개 완료. 브러쉬 · 화이트: 창이 닫혀 저장하지 않았어요. 브러쉬 · 레드: 쇼핑몰 상품에 연결 안 된 옵션이에요'
    )
  );
  expect(put).toHaveBeenCalledTimes(1);
  expect(onResult).not.toHaveBeenCalled();
});
