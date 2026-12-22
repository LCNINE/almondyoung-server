/** @jest-environment jsdom */

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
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
    data: { data: [{ id: 'supplier-1', name: '입점사 가' }] },
    isLoading: false,
    isError: false,
  }),
}));
jest.mock('@/lib/utils/direct-delivery-suppliers', () => ({
  directDeliverySuppliers: (list?: unknown[]) => list ?? [],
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

function mount(options: ReturnType<typeof optionsOf>, single = true) {
  client = new QueryClient();

  return render(
    <QueryClientProvider client={client}>
      <NewSkuDialog
        {...options}
        rowKey={single ? options.rows[0].key : null}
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

it('같은 이름의 재고가 있으면 만들지 않고 그 재고에 연결하게 한다', async () => {
  found('젤 [레드]', '젤 [레드] 구포장');
  const options = optionsOf(['레드']);
  mount(options);
  pickProfile();
  await submit();

  expect(onCreate).not.toHaveBeenCalled();
  expect(screen.getByText('이름이 같은 재고가 이미 있어요.')).toBeTruthy();

  await submit('이 재고에 연결하기');

  const [[linked]] = onLink.mock.calls;
  expect(linked.get(options.rows[0].key)?.id).toBe('젤 [레드]');
  expect(onClose).toHaveBeenCalledTimes(1);
});

it('같은 이름이 있는지 확인하지 못하면 만들지 않는다', async () => {
  mockSearch.mockRejectedValue({ response: { status: 403 } });
  mount(optionsOf(['레드']));
  pickProfile();
  await submit();

  expect(onCreate).not.toHaveBeenCalled();
  expect(screen.getByRole('alert').textContent).toContain(
    '재고를 볼 권한이 없어서 찾지 못했어요.'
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

  await act(async () => finish({ status: 'unread' }));

  expect(toast.error).toHaveBeenCalledWith(
    '새 재고가 만들어졌는지 확인하지 못했어요. 표 위에서 다시 확인해 주세요.'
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

  it('찾은 뒤 새로 생긴 재고가 있으면 그 옵션은 만들지 않는다', async () => {
    const options = optionsOf(['레드', '블루']);
    mount(options, false);
    await screen.findByText('만들 재고 2개');
    found('젤 [블루]');
    pickProfile();
    await submit('2개 만들고 연결하기');

    expect(onCreate).not.toHaveBeenCalled();
    await submit('있는 재고 1개에 연결하기');

    expect([...onLink.mock.calls[0][0].keys()]).toEqual([options.rows[1].key]);
    await submit('1개 만들고 연결하기');
    expect(onCreate.mock.calls[0][0]).toHaveLength(1);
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
