/**
 * @jest-environment jsdom
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { toast } from 'sonner';
import { CustomError } from '@/lib/api/customError';
import { skuGroupsClient } from '@/lib/api/domains/inventory/sku-groups.client';
import { skusClient } from '@/lib/api/domains/inventory/skus.client';
import { UNKNOWN_RESULT_MESSAGE } from '@/lib/api/transport-message';
import type { SkuResponseDto } from '@/lib/types/dto/inventory';
import { group, sku, skuDetail } from '../../utils/__fixtures__/stock';
import { StockLinkDialog } from './stock-link-dialog';

jest.mock('@/lib/api/domains/inventory/skus.client', () => ({
  skusClient: { getSku: jest.fn(), updateSku: jest.fn() },
}));
jest.mock('@/lib/api/domains/inventory/sku-groups.client', () => ({
  skuGroupsClient: { getSkuGroupMembers: jest.fn() },
}));
jest.mock('sonner', () => ({
  toast: { error: jest.fn(), success: jest.fn() },
}));

let mockAllowed = true;

jest.mock('@/hooks/use-permission', () => ({
  usePermissionCheck: () => ({ canRun: () => mockAllowed }),
}));

const update = jest.mocked(skusClient.updateSku);
const read = jest.mocked(skusClient.getSku);
const members = jest.mocked(skuGroupsClient.getSkuGroupMembers);
const onClose = jest.fn();
const onResult = jest.fn();

const white = sku({ skuId: 'sku-1', skuName: '화이트' });
const black = sku({ skuId: 'sku-2', skuName: '블랙' });

let server: Map<string, SkuResponseDto>;

const setServer = (id: string, over: Partial<SkuResponseDto>) =>
  server.set(id, skuDetail({ ...server.get(id), ...over }));

function open(skus = [white, black], all = skus) {
  for (const { skuId, skuName, stockType } of all) {
    if (!server.has(skuId)) {
      server.set(skuId, skuDetail({ id: skuId, name: skuName, stockType }));
    }
  }

  members.mockResolvedValue({
    groupId: 'g-1',
    groupName: '브러쉬',
    totalMembers: all.length,
    members: all.map(({ skuId, skuName }) => ({
      id: skuId,
      name: skuName,
      code: skuId,
    })),
  });

  return render(
    <QueryClientProvider client={new QueryClient()}>
      <StockLinkDialog
        group={group({ groupName: '브러쉬', skus })}
        warehouse={{ id: 'w-1', name: '부천 물류창고' }}
        onClose={onClose}
        onResult={onResult}
      />
    </QueryClientProvider>
  );
}

const on = () =>
  screen.getByRole<HTMLInputElement>('radio', { name: /만큼만 팔아요/ });
const off = () =>
  screen.getByRole<HTMLInputElement>('radio', { name: /계속 팔아요/ });
const button = (name: string) =>
  screen.getByRole<HTMLButtonElement>('button', { name });
const loaded = () => screen.findByText(/에 한꺼번에 적용돼요/);
const save = () => userEvent.click(button('저장'));

beforeEach(() => {
  jest.resetAllMocks();
  mockAllowed = true;
  update.mockResolvedValue(skuDetail());
  server = new Map();
  read.mockImplementation(async (id) => {
    const found = server.get(id);

    if (!found) {
      throw new CustomError({ message: 'SKU not found', statusCode: 404 });
    }

    return found;
  });
});

afterEach(cleanup);

it.each([
  ['physical', true, false],
  ['infinite', false, true],
] as const)(
  '모두 %s 면 그 값이 골라져 있다',
  async (stockType, isOn, isOff) => {
    open([
      { ...white, stockType },
      { ...black, stockType },
    ]);
    await loaded();

    expect([on().checked, off().checked]).toEqual([isOn, isOff]);
    expect(button('저장').disabled).toBe(false);
  }
);

it('섞여 있으면 고르지 않은 채 저장이 꺼진다', async () => {
  open([white, { ...black, stockType: 'infinite' }]);
  await loaded();

  expect([on().checked, off().checked]).toEqual([false, false]);
  expect(button('저장').disabled).toBe(true);
});

it.each([
  ['사용', on, 'physical'],
  ['미사용', off, 'infinite'],
])('%s 은 옵션마다 재고 유형만 보낸다', async (_name, radio, stockType) => {
  open([white, { ...black, stockType: 'infinite' }]);
  await loaded();
  await userEvent.click(radio());
  await save();

  await waitFor(() =>
    expect(onResult).toHaveBeenCalledWith({ done: 2, failed: [], skipped: [] })
  );
  expect(update.mock.calls).toEqual([
    ['sku-1', { stockType }],
    ['sku-2', { stockType }],
  ]);
});

it('직배송·위탁 옵션은 부르지 않고 건너뛴 이유를 남긴다', async () => {
  open([
    { ...white, stockType: 'drop_shipped' },
    { ...black, stockType: 'consignment' },
    sku({ skuId: 'sku-3', skuName: '핑크' }),
  ]);
  await loaded();
  expect(on().checked).toBe(true);
  await userEvent.click(off());
  await save();

  await waitFor(() =>
    expect(onResult).toHaveBeenCalledWith({
      done: 1,
      failed: [],
      skipped: [
        {
          name: '브러쉬 · 화이트',
          reason: '직배송·위탁 옵션은 바꾸지 않았어요',
        },
        { name: '브러쉬 · 블랙', reason: '직배송·위탁 옵션은 바꾸지 않았어요' },
      ],
    })
  );
  expect(update.mock.calls).toEqual([['sku-3', { stockType: 'infinite' }]]);
});

it('거절되거나 응답을 못 받아도 나머지를 끝까지 하고 성공으로 세지 않는다', async () => {
  update
    .mockRejectedValueOnce(
      new CustomError({
        message: '재고 유형 physical 인 SKU 는 배송 프로필이 필요합니다',
        statusCode: 400,
        response: { code: 'SKU_DELIVERY_PROFILE_REQUIRED' },
      })
    )
    .mockRejectedValueOnce(
      new CustomError({ message: UNKNOWN_RESULT_MESSAGE, statusCode: 500 })
    );
  open([white, black, sku({ skuId: 'sku-3', skuName: '핑크' })]);
  await loaded();
  await save();

  await waitFor(() =>
    expect(onResult).toHaveBeenCalledWith({
      done: 1,
      failed: [
        {
          name: '브러쉬 · 화이트',
          reason: '배송 프로필이 없어요. SKU 마스터 관리에서 먼저 골라 주세요',
        },
        {
          name: '브러쉬 · 블랙',
          reason:
            '응답을 받지 못해 바뀌었는지 알 수 없어요. 창을 다시 열어 확인해 주세요',
        },
      ],
      skipped: [],
    })
  );
  expect(update).toHaveBeenCalledTimes(3);
});

it('목록에서 가려진 옵션도 읽어 함께 바꾼다', async () => {
  open([white], [white, { ...black, stockType: 'infinite' }]);
  await loaded();

  expect(screen.getByText('옵션 2개')).toBeTruthy();
  expect(
    screen.getByText('목록에 안 보이는 옵션 1개도 함께 바뀌어요')
  ).toBeTruthy();
  expect(on().checked).toBe(false);

  await userEvent.click(on());
  await save();

  await waitFor(() => expect(onResult).toHaveBeenCalled());
  expect(update.mock.calls.map(([id]) => id)).toEqual(['sku-1', 'sku-2']);
});

it('목록이 옛 값이어도 서버의 지금 값으로 고르고 직배송을 가린다', async () => {
  setServer('sku-1', { id: 'sku-1', name: '화이트', stockType: 'infinite' });
  setServer('sku-2', { id: 'sku-2', name: '블랙', stockType: 'drop_shipped' });
  open();
  await loaded();

  expect([on().checked, off().checked]).toEqual([false, true]);
  expect(screen.getByText('직배송·위탁 옵션 1개는 바꾸지 않아요')).toBeTruthy();
});

it('보내기 직전에 다시 읽어 직배송이 됐으면 건너뛰고 못 읽으면 보내지 않는다', async () => {
  open([white, black, sku({ skuId: 'sku-3', skuName: '핑크' })]);
  await loaded();
  setServer('sku-1', { stockType: 'drop_shipped' });
  server.delete('sku-2');
  await userEvent.click(off());
  await save();

  await waitFor(() =>
    expect(onResult).toHaveBeenCalledWith({
      done: 1,
      failed: [
        {
          name: '브러쉬 · 블랙',
          reason: '지워진 옵션이에요. 목록을 새로 불러와 주세요',
        },
      ],
      skipped: [
        {
          name: '브러쉬 · 화이트',
          reason: '직배송·위탁 옵션은 바꾸지 않았어요',
        },
      ],
    })
  );
  expect(update.mock.calls).toEqual([['sku-3', { stockType: 'infinite' }]]);
});

it('응답이 끊겨 못 읽은 옵션은 바꾸지 않았다고 적는다', async () => {
  open();
  await loaded();
  read.mockRejectedValueOnce(new Error('끊김'));
  await save();

  await waitFor(() =>
    expect(onResult).toHaveBeenCalledWith({
      done: 1,
      failed: [
        {
          name: '브러쉬 · 화이트',
          reason: '옵션 정보를 읽지 못해 바꾸지 않았어요',
        },
      ],
      skipped: [],
    })
  );
  expect(update.mock.calls.map(([id]) => id)).toEqual(['sku-2']);
});

it('읽는 사이 창이 사라지면 보내지 않는다', async () => {
  const { unmount } = open([white]);
  await loaded();
  let finish = () => {};
  read.mockReturnValueOnce(
    new Promise((resolve) => (finish = () => resolve(skuDetail())))
  );
  await save();
  unmount();
  await act(async () => finish());

  await waitFor(() => expect(toast.error).toHaveBeenCalled());
  expect(update).not.toHaveBeenCalled();
});

it('옵션을 못 읽으면 저장하지 못하고 다시 읽을 수 있다', async () => {
  members.mockRejectedValueOnce(
    new CustomError({ message: '서버가 답하지 않아요', statusCode: 500 })
  );
  open();

  expect((await screen.findByRole('alert')).textContent).toContain(
    '서버가 답하지 않아요'
  );
  expect(button('저장').disabled).toBe(true);

  await userEvent.click(button('다시 시도'));
  await loaded();
  expect(update).not.toHaveBeenCalled();
});

it('권한이 없으면 저장이 꺼진다', async () => {
  mockAllowed = false;
  open();
  await loaded();

  expect(button('저장').disabled).toBe(true);
});

it('저장하는 동안 두 번 누르거나 닫을 수 없고, 창이 사라지면 남은 옵션은 보내지 않고 알린다', async () => {
  let finish = () => {};
  update.mockReturnValueOnce(
    new Promise((resolve) => (finish = () => resolve(skuDetail())))
  );
  const { unmount } = open();
  await loaded();
  await userEvent.dblClick(button('저장'));
  await waitFor(() => expect(update).toHaveBeenCalled());

  expect(button('닫기').disabled).toBe(true);
  await userEvent.keyboard('{Escape}');
  expect(onClose).not.toHaveBeenCalled();
  expect(update).toHaveBeenCalledTimes(1);

  unmount();
  await act(async () => finish());

  await waitFor(() =>
    expect(toast.error).toHaveBeenCalledWith(
      '부천 물류창고 브러쉬 재고연동: 1개 완료. 브러쉬 · 블랙: 창이 닫혀 저장하지 않았어요'
    )
  );
  expect(update).toHaveBeenCalledTimes(1);
  expect(onResult).not.toHaveBeenCalled();
});
