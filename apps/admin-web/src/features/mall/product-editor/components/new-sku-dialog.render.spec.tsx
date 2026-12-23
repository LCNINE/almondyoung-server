/** @jest-environment jsdom */

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { toast } from 'sonner';
import { inventoryQueryKeys } from '@/lib/services/inventory/query-keys';
import type { CreateSkusResult } from '../lib/use-editor-save';
import type { EditorRow } from '../model/editor-row';
import { NO_OPTIONS, addGroup, addValues } from '../model/option-edits';
import { NewSkuDialog } from './new-sku-dialog';

const mockSearch = jest.fn();

jest.mock('sonner', () => ({
  toast: Object.assign(jest.fn(), { success: jest.fn(), error: jest.fn() }),
}));
jest.mock('@/lib/api/domains/inventory/skus.client', () => ({
  skusClient: { searchAdvanced: (query: unknown) => mockSearch(query) },
}));
jest.mock('@/lib/services/inventory', () => ({
  useDeliveryProfiles: () => ({
    data: [{ id: 'profile-1', name: '기본 배송' }],
    isLoading: false,
    isError: false,
  }),
  useSuppliers: () => ({
    data: {
      data: [
        {
          id: 'supplier-1',
          name: '입점사 가',
          purchaseSettings: { isDirectDelivery: true },
        },
        { id: 'supplier-2', name: '일반 공급사', purchaseSettings: null },
      ],
    },
    isLoading: false,
    isError: false,
  }),
}));

const onCreate = jest.fn();
const onLink = jest.fn();
const onClose = jest.fn();
let client: QueryClient;

function found(...names: string[]) {
  mockSearch.mockImplementation(async ({ q }: { q: string }) => ({
    items: names.map((name) => ({ id: name, name, code: `C-${name}` })),
    total: names.length,
    q,
  }));
}

function optionsOf(
  names: string[],
  patch: (row: EditorRow, index: number) => EditorRow = (row) => row
) {
  const base = addGroup(NO_OPTIONS);
  const options = addValues(base, base.groups[0].clientId, names);

  return { groups: options.groups, rows: options.rows.map(patch) };
}

function scopeOf(rows: EditorRow[], text = '전체 옵션') {
  return { keys: new Set(rows.map((row) => row.key)), text };
}

function mount(
  options: ReturnType<typeof optionsOf>,
  single = true,
  scope = scopeOf(options.rows)
) {
  client = new QueryClient();

  return render(
    <QueryClientProvider client={client}>
      <NewSkuDialog
        {...options}
        rowKey={single ? options.rows[0].key : null}
        scope={scope}
        productName="젤"
        onCreate={onCreate}
        onLink={onLink}
        onClose={onClose}
      />
    </QueryClientProvider>
  );
}

async function submit(name = '만들고 연결하기') {
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name }));
  });
}

function pickProfile() {
  fireEvent.change(screen.getByLabelText(/^배송 프로필/), {
    target: { value: 'profile-1' },
  });
}

beforeAll(() => {
  global.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
});

beforeEach(() => {
  jest.resetAllMocks();
  found();
  onCreate.mockResolvedValue({ status: 'created', count: 1 });
});

afterEach(() => {
  cleanup();
  client.clear();
});

it('사입은 배송 프로필을 고르기 전에는 보내지 않는다', async () => {
  const options = optionsOf(['레드']);
  mount(options);
  await submit();

  expect(screen.getByText('배송 프로필을 골라 주세요.')).toBeTruthy();
  expect(onCreate).not.toHaveBeenCalled();

  pickProfile();
  await submit();

  expect(onCreate).toHaveBeenCalledWith([
    {
      rowKey: options.rows[0].key,
      sku: {
        name: '젤 [레드]',
        stockType: 'physical',
        deliveryProfileId: 'profile-1',
      },
    },
  ]);
  expect(onClose).toHaveBeenCalledTimes(1);
});

it('직배는 입점사를 묻고, 무제한은 둘 다 묻지 않는다', async () => {
  mount(optionsOf(['레드']));
  pickProfile();
  fireEvent.click(screen.getByRole('radio', { name: /^직배/ }));

  expect(screen.queryByLabelText(/^배송 프로필/)).toBeNull();
  await submit();
  expect(screen.getByText('직배 입점사를 골라 주세요.')).toBeTruthy();

  fireEvent.change(screen.getByLabelText(/^직배 입점사/), {
    target: { value: 'supplier-1' },
  });
  await submit();
  expect(onCreate.mock.calls[0][0][0].sku).toEqual({
    name: '젤 [레드]',
    stockType: 'drop_shipped',
    supplierIds: ['supplier-1'],
  });

  fireEvent.click(screen.getByRole('radio', { name: /^무제한/ }));
  expect(screen.queryByLabelText(/^배송 프로필/)).toBeNull();
  expect(screen.queryByLabelText(/^직배 입점사/)).toBeNull();
  await submit();
  expect(onCreate.mock.calls[1][0][0].sku).toEqual({
    name: '젤 [레드]',
    stockType: 'infinite',
  });
});

describe('이미 같은 이름의 재고가 있을 때', () => {
  function taken(...entries: [name: string, ids: string[]][]) {
    return {
      status: 'taken',
      taken: entries.map(([name, ids]) => ({
        name,
        skus: ids.map((id) => ({ id, name })),
      })),
    };
  }

  it('그 이름을 보여 주고, 확인을 거쳐 그 재고에 연결한다', async () => {
    onCreate.mockResolvedValue(taken(['젤 [레드]', ['s1']]));
    const options = optionsOf(['레드']);
    mount(options);
    pickProfile();
    await submit();

    const notice = screen.getByRole('alert');
    expect(notice.textContent).toContain('이미 같은 이름의 재고가 있어요');
    expect(notice.textContent).toContain('젤 [레드]');

    await submit('이 재고에 연결하기');
    expect(onLink).not.toHaveBeenCalled();
    expect(document.querySelector('[data-link]')?.textContent).toBe(
      '레드젤 [레드]'
    );

    await submit('1개 연결하기');
    expect([...onLink.mock.calls[0][0]]).toEqual([
      [options.rows[0].key, { id: 's1', name: '젤 [레드]' }],
    ]);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('같은 이름이 여럿이거나 다른 옵션이 쓰는 재고면 직접 고르게 한다', async () => {
    onCreate.mockResolvedValue(taken(['젤 [레드]', ['s1', 's2']]));
    const { unmount } = mount(optionsOf(['레드']));
    pickProfile();
    await submit();

    expect(screen.getByText(/표에서 직접 골라 주세요/)).toBeTruthy();
    expect(
      screen.queryByRole('button', { name: /재고.*연결하기$/ })
    ).toBeNull();
    unmount();

    onCreate.mockResolvedValue(taken(['젤 [레드]', ['s1']]));
    mount(
      optionsOf(['레드', '블루'], (row, index) =>
        index === 1 ? { ...row, sku: { id: 's1', name: '젤 [레드]' } } : row
      )
    );
    pickProfile();
    await submit();

    expect(screen.getByText(/표에서 직접 골라 주세요/)).toBeTruthy();
    expect(
      screen.queryByRole('button', { name: /재고.*연결하기$/ })
    ).toBeNull();
  });

  it('다른 옵션도 맞는 재고면 어느 옵션의 것인지 정하지 않는다', async () => {
    onCreate.mockResolvedValue(taken(['젤 [AB]', ['s1']]));
    mount(optionsOf(['AB', 'A B']));
    pickProfile();
    await submit();

    expect(screen.getByText(/표에서 직접 골라 주세요/)).toBeTruthy();
    expect(
      screen.queryByRole('button', { name: /재고.*연결하기$/ })
    ).toBeNull();
  });

  it('판매 안 함인 옵션도 이미 있는 이름을 알려 준다', async () => {
    onCreate.mockResolvedValue(taken(['젤 [레드]', ['s1']]));
    mount(optionsOf(['레드'], (row) => ({ ...row, active: false })));
    pickProfile();
    await submit();

    expect(
      screen.getByRole('button', { name: '이 재고에 연결하기' })
    ).toBeTruthy();
  });

  it('여러 개 중 일부만 있으면 있는 것은 연결하고 나머지는 이어서 만든다', async () => {
    onCreate.mockResolvedValueOnce(
      taken(['젤 [레드]', ['s1']], ['젤 [블루]', ['s2', 's3']])
    );
    const options = optionsOf(['레드', '블루', '그린']);
    mount(options, false);
    await screen.findByText('만들 재고 3개');
    pickProfile();
    await submit('3개 만들고 연결하기');

    expect(screen.getByText('만들 재고 1개')).toBeTruthy();
    await submit('이 재고에 연결하기');
    await submit('1개 연결하기');

    expect([...onLink.mock.calls[0][0].keys()]).toEqual([options.rows[0].key]);
    expect(onClose).not.toHaveBeenCalled();

    await submit('1개 만들고 연결하기');
    expect(
      onCreate.mock.calls[1][0].map(
        ({ sku }: { sku: { name: string } }) => sku.name
      )
    ).toEqual(['젤 [그린]']);
  });
});

it('같은 이름이 있는지 확인하지 못했으면 이유를 알리고 창을 둔다', async () => {
  onCreate.mockResolvedValue({
    status: 'unchecked',
    reason: '재고를 볼 권한이 없어서 찾지 못했어요.',
  });
  mount(optionsOf(['레드']));
  pickProfile();
  await submit();

  expect(screen.getByRole('alert').textContent).toContain(
    '재고를 볼 권한이 없어서 찾지 못했어요.'
  );
  expect(onClose).not.toHaveBeenCalled();
});

describe('결과를 모르면', () => {
  function lockedFields() {
    return [
      screen.getByLabelText(/재고 이름/),
      screen.getByRole('radio', { name: /^무제한/ }),
      screen.getByLabelText(/^배송 프로필/),
    ].map((field) => field.matches(':disabled'));
  }

  it('창을 닫지 않고 모든 칸을 잠그며, 다시 확인이 같은 줄로 다시 보낸다', async () => {
    onCreate
      .mockResolvedValueOnce({ status: 'unknown' })
      .mockResolvedValueOnce({ status: 'created', count: 1 });
    mount(optionsOf(['레드']));
    pickProfile();
    await submit();

    expect(screen.getByRole('alert').textContent).toContain(
      '재고가 만들어졌는지 아직 알 수 없어요. 다시 확인을 눌러 주세요.'
    );
    expect(lockedFields()).toEqual([true, true, true]);
    expect(onClose).not.toHaveBeenCalled();
    expect(toast.success).not.toHaveBeenCalled();

    await submit('다시 확인');

    expect(onCreate).toHaveBeenCalledTimes(2);
    expect(onCreate.mock.calls[1]).toEqual(onCreate.mock.calls[0]);
    expect(toast.success).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it.each([
    { status: 'refused', reason: '공급사가 없어요.' },
    { status: 'taken', taken: [{ name: '젤 [레드]', skus: [] }] },
  ])('$status 로 끝나면 모든 칸을 함께 푼다', async (result) => {
    onCreate
      .mockResolvedValueOnce({ status: 'unknown' })
      .mockResolvedValueOnce(result);
    mount(optionsOf(['레드']));
    pickProfile();
    await submit();
    await submit('다시 확인');

    expect(lockedFields()).toEqual([false, false, false]);
    expect(
      screen.getByRole('button', { name: '만들고 연결하기' })
    ).toBeTruthy();
  });

  it.each([
    [
      '만든 재고가 찾아져도',
      () => found('젤 [레드]', '젤 [블루]'),
      '이름이 같은 재고가 있는 옵션 2개는 뺐어요.',
    ],
    [
      '다시 찾기가 실패해도',
      () => mockSearch.mockRejectedValue(new Error('offline')),
      '다시 찾기',
    ],
  ])(
    '한 번에 만들기는 %s 목록과 다시 확인 단추를 둔다',
    async (_name, search, sign) => {
      onCreate.mockResolvedValue({ status: 'unknown' });
      mount(optionsOf(['레드', '블루']), false);
      await screen.findByText('만들 재고 2개');
      pickProfile();
      await submit('2개 만들고 연결하기');

      search();
      await act(async () => {
        await client.invalidateQueries({
          queryKey: inventoryQueryKeys.skusRoot,
        });
      });
      await screen.findByText(sign);

      expect(screen.getByText('만들 재고 2개')).toBeTruthy();
      await submit('다시 확인');
      expect(onCreate).toHaveBeenCalledTimes(2);
      expect(onCreate.mock.calls[1]).toEqual(onCreate.mock.calls[0]);
    }
  );
});

it('보내는 동안 다시 누르거나 닫을 수 없다', async () => {
  let finish: (result: CreateSkusResult) => void = () => undefined;
  onCreate.mockReturnValue(
    new Promise((resolve) => {
      finish = resolve;
    })
  );
  mount(optionsOf(['레드']));
  pickProfile();
  await submit();
  await submit();
  fireEvent.keyDown(document.activeElement ?? document.body, {
    key: 'Escape',
  });

  expect(onCreate).toHaveBeenCalledTimes(1);
  expect(onClose).not.toHaveBeenCalled();

  await act(async () => finish({ status: 'changed' }));

  expect(toast.error).toHaveBeenCalledWith(
    '그 사이 옵션이 바뀌어서 만들지 않았어요. 표를 확인해 주세요.'
  );
  expect(onClose).toHaveBeenCalledTimes(1);
});

describe('한 번에 만들기', () => {
  it('재고가 있을 만한 옵션과 판매 안 함은 빼고 한 요청으로 만든다', async () => {
    found('젤 [블루]');
    const options = optionsOf(['레드', '블루', '그린', '블랙'], (row, index) =>
      index === 3 ? { ...row, active: false } : row
    );
    mount(options, false);
    await screen.findByText('만들 재고 2개');

    expect(
      screen.getByText('이름이 같은 재고가 있는 옵션 1개는 뺐어요.')
    ).toBeTruthy();
    expect(
      screen.getByText('판매 안 함으로 둔 옵션 1개는 뺐어요.')
    ).toBeTruthy();

    pickProfile();
    await submit('2개 만들고 연결하기');

    expect(onCreate).toHaveBeenCalledTimes(1);
    expect(
      onCreate.mock.calls[0][0].map(
        ({ sku }: { sku: { name: string } }) => sku.name
      )
    ).toEqual(['젤 [레드]', '젤 [그린]']);
  });

  it('거절되면 재고 목록을 다시 읽어도 이유와 고른 값이 남는다', async () => {
    let refuse: () => void = () => undefined;
    onCreate.mockImplementation(() => {
      mockSearch.mockReturnValue(new Promise(() => undefined));
      void client.invalidateQueries({ queryKey: inventoryQueryKeys.skusRoot });

      return new Promise((resolve) => {
        refuse = () =>
          resolve({ status: 'refused', reason: '공급사가 없어요.' });
      });
    });
    mount(optionsOf(['레드', '블루']), false);
    await screen.findByText('만들 재고 2개');
    pickProfile();
    await submit('2개 만들고 연결하기');

    await act(async () => refuse());

    expect(
      screen.getByText('재고를 만들지 못했어요. 공급사가 없어요.')
    ).toBeTruthy();
    expect(screen.getByDisplayValue('기본 배송')).toBeTruthy();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('고른 범위만 세고 몇 개인지 알린다', async () => {
    const options = optionsOf(['레드', '블루', '그린']);
    mount(
      options,
      false,
      scopeOf(options.rows.slice(0, 2), '지금 보이는 옵션 2개')
    );

    expect(await screen.findByText('만들 재고 2개')).toBeTruthy();
    expect(screen.getByText(/^지금 보이는 옵션 2개 중/)).toBeTruthy();
  });

  it('다시 찾아 새로 맞는 재고가 나오면 만들 목록에서 빼고 고른 값은 둔다', async () => {
    mount(optionsOf(['레드', '블루']), false);
    await screen.findByText('만들 재고 2개');
    pickProfile();
    mockSearch.mockRejectedValue(new Error('offline'));
    await act(async () => {
      await client.invalidateQueries({ queryKey: inventoryQueryKeys.skusRoot });
    });
    const retry = await screen.findByRole('button', { name: '다시 찾기' });

    found('젤 [레드]');
    fireEvent.click(retry);

    expect(await screen.findByText('만들 재고 1개')).toBeTruthy();
    expect(
      screen.getByText('이름이 같은 재고가 있는 옵션 1개는 뺐어요.')
    ).toBeTruthy();
    expect(screen.getByDisplayValue('기본 배송')).toBeTruthy();

    await submit('1개 만들고 연결하기');
    expect(
      onCreate.mock.calls[0][0].map(
        ({ sku }: { sku: { name: string } }) => sku.name
      )
    ).toEqual(['젤 [블루]']);
  });

  it('재고를 다시 읽다 실패하면 고른 값은 두고 만들기를 막는다', async () => {
    mount(optionsOf(['레드']), false);
    await screen.findByText('만들 재고 1개');
    pickProfile();
    mockSearch.mockRejectedValue(new Error('offline'));
    await act(async () => {
      await client.invalidateQueries({ queryKey: inventoryQueryKeys.skusRoot });
    });

    const button = screen.getByRole('button', { name: '1개 만들고 연결하기' });
    await waitFor(() => expect(button.hasAttribute('disabled')).toBe(true));
    expect(screen.getByDisplayValue('기본 배송')).toBeTruthy();

    found();
    await submit('다시 찾기');
    await waitFor(() => expect(button.hasAttribute('disabled')).toBe(false));
  });

  it('500개를 넘으면 보내지 않고 알린다', async () => {
    mount(
      optionsOf(Array.from({ length: 501 }, (_, index) => `값${index}`)),
      false
    );

    expect(
      await screen.findByText(/만들 재고가 501개예요. 한 번에 500개까지/)
    ).toBeTruthy();
    expect(screen.queryByRole('button', { name: /만들고/ })).toBeNull();
  });

  it('재고를 읽지 못하면 만들 것이 있다고 하지 않는다', async () => {
    mockSearch.mockRejectedValue(new Error('offline'));
    mount(optionsOf(['레드']), false);

    expect(
      await screen.findByText(
        '재고를 찾지 못했어요. 잠시 뒤 다시 시도해 주세요.'
      )
    ).toBeTruthy();
    expect(screen.queryByRole('button', { name: /만들고/ })).toBeNull();
  });
});

it('일부만 만들었으면 창을 닫지 않고 확인되지 않은 재고를 모두 알려 준다', async () => {
  onCreate.mockResolvedValue({
    status: 'partial',
    count: 1,
    missing: ['젤 [레드]', '젤 [블루]'],
  });
  mount(optionsOf(['레드']));
  pickProfile();
  await submit();

  expect(
    screen.getByText(
      /새 재고 1개를 만들고 연결했어요[^]*2개[^]*젤 \[레드\][^]*젤 \[블루\]/
    )
  ).toBeTruthy();
  expect(toast.success).not.toHaveBeenCalled();
  expect(onClose).not.toHaveBeenCalled();
});

it('판매 중 상품이면 연결은 반영할 때 시작된다고 알려 준다', async () => {
  const options = optionsOf(['레드']);
  client = new QueryClient();
  render(
    <QueryClientProvider client={client}>
      <NewSkuDialog
        {...options}
        isLive
        rowKey={options.rows[0].key}
        scope={scopeOf(options.rows)}
        productName="젤"
        onCreate={onCreate}
        onLink={onLink}
        onClose={onClose}
      />
    </QueryClientProvider>
  );
  expect(screen.getByText(/연결은 쇼핑몰에 반영할 때 시작돼요/)).toBeTruthy();

  pickProfile();
  await submit();

  expect(toast.success).toHaveBeenCalledWith(
    '새 재고 1개를 만들었어요. 연결은 쇼핑몰에 반영할 때 시작돼요.'
  );
});
