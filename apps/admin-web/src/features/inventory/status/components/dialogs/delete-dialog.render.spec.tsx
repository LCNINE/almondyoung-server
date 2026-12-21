/**
 * @jest-environment jsdom
 */
import {
  onlineManager,
  QueryClient,
  QueryClientProvider,
} from '@tanstack/react-query';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { toast } from 'sonner';
import { CustomError } from '@/lib/api/customError';
import { skuGroupsClient } from '@/lib/api/domains/inventory/sku-groups.client';
import { skusClient } from '@/lib/api/domains/inventory/skus.client';
import {
  REJECTED_MESSAGE,
  UNKNOWN_RESULT_MESSAGE,
} from '@/lib/api/transport-message';
import { inventoryQueryKeys } from '@/lib/services/inventory';
import { group, sku } from '../../utils/__fixtures__/stock';
import type { GroupOptions } from '../../utils/group-members';
import { DeleteDialog } from './delete-dialog';

jest.mock('@/lib/api/domains/inventory/skus.client', () => ({
  skusClient: { deleteSku: jest.fn() },
}));
jest.mock('@/lib/api/domains/inventory/sku-groups.client', () => ({
  skuGroupsClient: {
    deleteEmptySkuGroup: jest.fn(),
    getSkuGroupMembers: jest.fn(),
  },
}));
jest.mock('sonner', () => ({
  toast: { error: jest.fn(), success: jest.fn() },
}));

let mockAllowed = true;

jest.mock('@/hooks/use-permission', () => ({
  usePermissionCheck: () => ({ canRun: () => mockAllowed }),
}));

const calls: string[] = [];
const removeSku = jest.mocked(skusClient.deleteSku);
const removeGroup = jest.mocked(skuGroupsClient.deleteEmptySkuGroup);
const members = jest.mocked(skuGroupsClient.getSkuGroupMembers);
const onClose = jest.fn();
const onResult = jest.fn();
const option = (id: string) => ({ skuId: id, skuName: `옵션 ${id}` });
const membersOf = (groupId: string, ids: string[]) => ({
  groupId,
  groupName: '브러쉬',
  totalMembers: ids.length,
  members: ids.map((id) => ({ id, name: `옵션 ${id}`, code: id })),
});
const brush: GroupOptions = {
  group: group({ groupId: 'g-1', groupName: '브러쉬' }),
  options: [option('a'), option('b'), option('c')],
};
const single: GroupOptions = {
  group: group({
    groupId: null,
    groupName: '낱개',
    skus: [sku(option('d'))],
  }),
  options: [option('d')],
};
const refused = (statusCode: number, code: string, message: string) =>
  new CustomError({ message, statusCode, response: { code, message } });
const IN_STOCK = refused(
  409,
  'CONFLICT',
  'Cannot delete SKU b: Has active stock of 3 units.'
);

let client: QueryClient;

const ui = (plan: GroupOptions[], target: 'product' | 'option') => (
  <QueryClientProvider client={client}>
    <DeleteDialog
      target={target}
      plan={plan}
      onClose={onClose}
      onResult={onResult}
    />
  </QueryClientProvider>
);
const button = (name: string) =>
  screen.getByRole<HTMLButtonElement>('button', { name });
const result = async () => {
  await waitFor(() => expect(onResult).toHaveBeenCalledTimes(1));

  return onResult.mock.calls[0][0];
};
const hold = () => {
  let finish = () => {};
  removeSku.mockImplementationOnce((id) => {
    calls.push(id);

    return new Promise((resolve) => (finish = resolve));
  });

  return () => act(async () => finish());
};

beforeEach(() => {
  jest.resetAllMocks();
  calls.length = 0;
  client = new QueryClient();
  mockAllowed = true;
  members.mockImplementation(async (id) => membersOf(id, ['a', 'b', 'c']));
  removeSku.mockImplementation(async (id) => void calls.push(id));
  removeGroup.mockImplementation(async (id) => void calls.push(id));
});

afterEach(() => {
  cleanup();
  onlineManager.setOnline(true);
});

it('옵션삭제는 몇 개인지 묻고 확인해야 옵션만 지운다', async () => {
  render(ui([{ ...brush, options: brush.options.slice(0, 2) }], 'option'));

  expect(screen.getByRole('dialog', { name: '옵션삭제' })).toBeTruthy();
  expect(screen.getByText('옵션 2개를 지울까요?')).toBeTruthy();
  expect(document.activeElement).toBe(button('취소'));
  expect(calls).toEqual([]);

  await userEvent.click(button('지우기'));

  expect(await result()).toEqual({ done: 2, failed: [], skipped: [] });
  expect(calls).toEqual(['a', 'b']);
});

it('취소하면 아무것도 보내지 않는다', async () => {
  render(ui([brush], 'product'));
  await userEvent.click(button('취소'));

  expect(onClose).toHaveBeenCalledTimes(1);
  expect(calls).toEqual([]);
});

it('상품 삭제는 옵션을 모두 지운 뒤 그 상품을 지우고 그룹이 없으면 옵션만 지운다', async () => {
  render(ui([brush, single], 'product'));
  expect(screen.getByText('상품 2개(옵션 4개)를 지울까요?')).toBeTruthy();
  await userEvent.click(button('지우기'));

  expect(await result()).toEqual({ done: 4, failed: [], skipped: [] });
  expect(calls).toEqual(['a', 'b', 'c', 'g-1', 'd']);
});

it.each([
  ['재고가 남으면', IN_STOCK, '재고가 남아 있어요'],
  [
    '결과를 모르면',
    new CustomError({ message: UNKNOWN_RESULT_MESSAGE, statusCode: 500 }),
    '응답을 받지 못해 지워졌는지 알 수 없어요. 목록을 새로 불러와 확인해 주세요',
  ],
])(
  '옵션 하나가 %s 그 상품만 남기고 나머지는 이어서 지운다',
  async (_name, err, reason) => {
    removeSku.mockResolvedValueOnce().mockRejectedValueOnce(err);
    render(ui([brush, single], 'product'));
    await userEvent.click(button('지우기'));

    expect(await result()).toEqual({
      done: 3,
      failed: [{ name: '브러쉬 · 옵션 b', reason }],
      skipped: [],
    });
    expect(removeSku.mock.calls.map(([id]) => id)).toEqual([
      'a',
      'b',
      'c',
      'd',
    ]);
    expect(removeGroup).not.toHaveBeenCalled();
  }
);

it('그 사이 옵션이 더 생긴 상품은 지우지 않았다고 알린다', async () => {
  removeGroup.mockRejectedValueOnce(
    refused(409, 'SKU_GROUP_NOT_EMPTY', '옵션이 남아 있어요')
  );
  render(ui([brush], 'product'));
  await userEvent.click(button('지우기'));

  expect(await result()).toEqual({
    done: 3,
    failed: [
      { name: '브러쉬', reason: '옵션이 남아 있어 상품을 지우지 않았어요' },
    ],
    skipped: [],
  });
});

it('이미 지워진 옵션은 실패로 알리고 그 상품은 지우지 않는다', async () => {
  removeSku.mockRejectedValueOnce(
    refused(404, 'NOT_FOUND', 'SKU with ID a not found')
  );
  render(ui([brush], 'product'));
  await userEvent.click(button('지우기'));

  expect(await result()).toEqual({
    done: 2,
    failed: [{ name: '브러쉬 · 옵션 a', reason: '이미 지워진 옵션이에요' }],
    skipped: [],
  });
  expect(removeGroup).not.toHaveBeenCalled();
});

it('이미 지워진 상품도 실패로 알린다', async () => {
  removeGroup.mockRejectedValueOnce(
    refused(404, 'NOT_FOUND', 'SKU group g-1 not found')
  );
  render(ui([brush], 'product'));
  await userEvent.click(button('지우기'));

  expect(await result()).toEqual({
    done: 3,
    failed: [{ name: '브러쉬', reason: '이미 지워진 상품이에요' }],
    skipped: [],
  });
});

it.each([
  ['빠졌으면', ['a', 'b']],
  ['더 생겼으면', ['a', 'b', 'c', 'z']],
  ['다른 것으로 바뀌었으면', ['a', 'b', 'z']],
])(
  '확인 창을 연 뒤 옵션이 %s 하나도 지우지 않고 창을 닫고 목록을 다시 읽는다',
  async (_name, ids) => {
    members.mockImplementation(async () => membersOf('g-1', ids));
    const invalidate = jest.spyOn(client, 'invalidateQueries');
    render(ui([single, brush], 'product'));
    await userEvent.click(button('지우기'));

    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(toast.error).toHaveBeenCalledWith(
      '그 사이 상품 구성이 바뀌었어요. 목록을 다시 불러올게요'
    );
    expect(invalidate.mock.calls).toEqual([[{ queryKey: ['stocks'] }]]);
    expect(calls).toEqual([]);
    expect(onResult).not.toHaveBeenCalled();
  }
);

it('같은 옵션이 두 상품 사이에서 자리를 바꿔도 지우지 않는다', async () => {
  const other: GroupOptions = {
    group: group({ groupId: 'g-2', groupName: '거울' }),
    options: [option('e')],
  };
  members.mockImplementation(async (id) =>
    membersOf(id, id === 'g-1' ? ['a', 'b'] : ['c', 'e'])
  );
  render(ui([brush, other], 'product'));
  await userEvent.click(button('지우기'));

  await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  expect(calls).toEqual([]);
});

it('캐시에 읽어 둔 옵션이 있어도 서버에서 다시 읽는다', async () => {
  client.setQueryData(
    inventoryQueryKeys.skuGroupMembers('g-1'),
    membersOf('g-1', ['a', 'b', 'c'])
  );
  members.mockImplementation(async () => membersOf('g-1', ['a']));
  render(ui([brush], 'product'));
  await userEvent.click(button('지우기'));

  await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  expect(members).toHaveBeenCalledTimes(1);
  expect(calls).toEqual([]);
});

it.each([
  [
    refused(504, '', 'Upstream request timed out after 30000ms'),
    '상품의 옵션을 읽지 못했어요. 잠시 뒤 다시 시도해 주세요',
  ],
  [refused(403, 'FORBIDDEN', 'Forbidden'), '상품의 옵션을 볼 권한이 없어요'],
  [
    new CustomError({
      message: REJECTED_MESSAGE,
      statusCode: 403,
      response: '',
    }),
    '상품의 옵션을 볼 권한이 없어요',
  ],
])('지우기 전에 옵션을 다시 읽지 못하면 지우지 않는다', async (err, text) => {
  members.mockRejectedValueOnce(err);
  render(ui([brush], 'product'));
  await userEvent.click(button('지우기'));

  expect((await screen.findByRole('alert')).textContent).toBe(text);
  expect(onClose).not.toHaveBeenCalled();
  expect(calls).toEqual([]);
});

it('다시 누르면 앞서 끝나지 않은 조회를 쓰지 않고 모두 새로 읽는다', async () => {
  const other: GroupOptions = {
    group: group({ groupId: 'g-2', groupName: '거울' }),
    options: [option('e')],
  };
  let finishOld = () => {};
  members.mockRejectedValueOnce(new Error('끊김')).mockReturnValueOnce(
    new Promise((resolve) => {
      finishOld = () => resolve(membersOf('g-2', ['e']));
    })
  );
  render(ui([brush, other], 'product'));
  await userEvent.click(button('지우기'));
  await screen.findByRole('alert');

  members.mockImplementation(async (id) =>
    membersOf(id, id === 'g-1' ? ['a', 'b', 'c'] : ['e', 'z'])
  );
  await userEvent.click(button('지우기'));
  await act(async () => finishOld());

  await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  expect(members.mock.calls.map(([id]) => id)).toEqual([
    'g-1',
    'g-2',
    'g-1',
    'g-2',
  ]);
  expect(calls).toEqual([]);
});

it('옵션삭제는 상품의 옵션을 다시 읽지 않는다', async () => {
  render(ui([brush], 'option'));
  await userEvent.click(button('지우기'));

  await result();
  expect(members).not.toHaveBeenCalled();
});

it('403 을 받으면 남은 옵션과 상품은 보내지 않는다', async () => {
  const err = new CustomError({
    message: '이 작업에는 재고 관리 권한이 필요합니다.',
    statusCode: 403,
    response: { code: 'FORBIDDEN', message: 'Forbidden resource' },
  });
  removeSku.mockRejectedValueOnce(err);
  members.mockResolvedValue(membersOf('g-1', ['a', 'b']));
  render(
    ui([{ ...brush, options: [option('a'), option('b')] }, single], 'product')
  );
  await userEvent.click(button('지우기'));

  const reason = '권한이 없어 지우지 않았어요';
  expect(await result()).toEqual({
    done: 0,
    failed: [
      { name: '브러쉬 · 옵션 a', reason: err.message },
      { name: '브러쉬 · 옵션 b', reason },
      { name: '낱개 · 옵션 d', reason },
    ],
    skipped: [],
  });
  expect(removeSku).toHaveBeenCalledTimes(1);
  expect(removeGroup).not.toHaveBeenCalled();
});

describe('SKU 그룹 캐시', () => {
  const groupReads = async (target: 'product' | 'option') => {
    const invalidate = jest.spyOn(client, 'invalidateQueries');
    render(ui([brush], target));
    await userEvent.click(button('지우기'));
    await result();

    return invalidate.mock.calls.filter(
      ([filters]) => filters?.queryKey === inventoryQueryKeys.skuGroups
    ).length;
  };

  it.each(['product', 'option'] as const)(
    '%s 를 지우면 끝난 뒤 한 번 다시 읽게 한다',
    async (target) => {
      expect(await groupReads(target)).toBe(1);
    }
  );

  it('결과를 모르기만 해도 다시 읽게 한다', async () => {
    removeSku.mockRejectedValue(
      new CustomError({ message: UNKNOWN_RESULT_MESSAGE, statusCode: 500 })
    );
    expect(await groupReads('option')).toBe(1);
  });

  it('모두 거절되면 그대로 둔다', async () => {
    removeSku.mockRejectedValue(IN_STOCK);
    expect(await groupReads('option')).toBe(0);
  });
});

it('두 번 눌러도 한 번만 지우고 지우는 동안 닫을 수 없다', async () => {
  const finish = hold();
  render(ui([single], 'option'));
  await userEvent.dblClick(button('지우기'));

  expect(button('취소').disabled).toBe(true);
  await userEvent.keyboard('{Escape}');
  expect(onClose).not.toHaveBeenCalled();

  await finish();
  await result();
  expect(calls).toEqual(['d']);
});

it('권한이 없으면 지우기가 꺼진다', () => {
  mockAllowed = false;
  render(ui([brush], 'product'));

  expect(button('지우기').disabled).toBe(true);
});

it('지우는 동안 권한이 사라지면 남은 옵션과 상품은 보내지 않는다', async () => {
  const finish = hold();
  const { rerender } = render(ui([brush], 'product'));
  await userEvent.click(button('지우기'));
  await waitFor(() => expect(calls).toEqual(['a']));

  mockAllowed = false;
  rerender(ui([brush], 'product'));
  await finish();

  expect(await result()).toMatchObject({
    done: 1,
    failed: [
      { name: '브러쉬 · 옵션 b', reason: '권한이 바뀌어 지우지 않았어요' },
      { name: '브러쉬 · 옵션 c' },
    ],
  });
  expect(calls).toEqual(['a']);
});

it('마지막 옵션을 지우는 동안 권한이 사라져도 상품은 보내지 않는다', async () => {
  const finish = hold();
  const plan = [{ ...brush, options: [option('a')] }];
  members.mockResolvedValue(membersOf('g-1', ['a']));
  const { rerender } = render(ui(plan, 'product'));
  await userEvent.click(button('지우기'));
  await waitFor(() => expect(calls).toEqual(['a']));

  mockAllowed = false;
  rerender(ui(plan, 'product'));
  await finish();

  expect(await result()).toMatchObject({ failed: [{ name: '브러쉬' }] });
  expect(calls).toEqual(['a']);
});

it('지우는 동안 화면을 떠나면 남은 것은 보내지 않고 알린다', async () => {
  const finish = hold();
  const { unmount } = render(ui([brush], 'product'));
  await userEvent.click(button('지우기'));
  await waitFor(() => expect(calls).toEqual(['a']));

  unmount();
  await finish();

  await waitFor(() =>
    expect(toast.error).toHaveBeenCalledWith(
      '상품 삭제: 1개 완료. 브러쉬 · 옵션 b: 창이 닫혀 지우지 않았어요. 브러쉬 · 옵션 c: 창이 닫혀 지우지 않았어요'
    )
  );
  expect(calls).toEqual(['a']);
  expect(onResult).not.toHaveBeenCalled();
});

it('연결이 끊겨도 요청을 쌓아 두지 않고 바로 보낸다', async () => {
  onlineManager.setOnline(false);
  members.mockResolvedValue(membersOf('g-1', ['a']));
  render(ui([{ ...brush, options: [option('a')] }], 'product'));
  await userEvent.click(button('지우기'));

  await result();
  expect(calls).toEqual(['a', 'g-1']);
});
