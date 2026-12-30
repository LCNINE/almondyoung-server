/** @jest-environment jsdom */

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  act,
  cleanup,
  configure,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { toast } from 'sonner';
import type { MyDraftListItem } from '@/lib/types/dto/products';
import { takeSeed } from '../lib/seed-store';
import { StartScreen } from './start-screen';

type Query = {
  q?: string;
  unlinked?: boolean;
  limit: number;
  offset: number;
};

const PERMISSIONS = [
  'catalog.product.read',
  'catalog.product.write',
  'catalog.price.write',
  'order.matching.write',
  'inventory.stock.read',
];
const GEL = Array.from({ length: 22 }, (_, index) => ({
  id: `gel-${index}`,
  name: `젤 [${index}호]`,
  code: `G${index}`,
}));
const SKUS = [
  ...GEL,
  { id: 'nail', name: '젤 네일 [핑크]', code: 'N1' },
  { id: 'glue', name: '글루', code: 'B1' },
];
const LINKED = 'gel-21';

// 검색은 입력이 멈추고 300ms 뒤에 나간다. 느린 러너에서는 목록이 바뀌기까지 기본 1초를 넘긴다
configure({ asyncUtilTimeout: 4000 });
jest.setTimeout(20_000);

const mockSearch = jest.fn();
const mockCreate = jest.fn();
const mockDrafts = jest.fn();
const mockReplace = jest.fn();
let mockHeld: string[] = PERMISSIONS;
let client: QueryClient;

jest.mock('next/navigation', () => ({
  useRouter: () => ({ replace: mockReplace, push: jest.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));
jest.mock('next/link', () => ({
  __esModule: true,
  default: ({ href, children }: { href: string; children: string }) => (
    <a href={href}>{children}</a>
  ),
}));
jest.mock('sonner', () => ({ toast: { error: jest.fn() } }));
jest.mock('@/lib/services/users', () => ({
  useMyPermissions: () => ({
    isPending: false,
    isError: false,
    data: { roles: [], permissions: new Set(mockHeld) },
  }),
}));
jest.mock('@/lib/api/domains', () => ({
  products: {
    masters: {
      create: () => mockCreate(),
      getListSummary: async () => ({ data: [], total: 0, page: 1, limit: 20 }),
    },
    versions: { listMyDrafts: () => mockDrafts() },
  },
}));
jest.mock('@/lib/api/domains/inventory/skus.client', () => ({
  skusClient: { searchAdvanced: (query: unknown) => mockSearch(query) },
}));

function mount() {
  return render(
    <QueryClientProvider client={client}>
      <StartScreen />
    </QueryClientProvider>
  );
}

function card(name: RegExp) {
  return screen.getByRole<HTMLButtonElement>('button', { name });
}

function back() {
  return screen.queryByRole<HTMLButtonElement>('button', {
    name: '← 방법 다시 고르기',
  });
}

function search(text: string) {
  fireEvent.change(screen.getByLabelText('재고 이름이나 코드로 찾기'), {
    target: { value: text },
  });
}

function gelGroup() {
  return screen.findByRole<HTMLButtonElement>('checkbox', {
    name: /^젤\s*옵션/,
  });
}

function wait(ms: number) {
  return act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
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
  mockHeld = PERMISSIONS;
  mockCreate.mockResolvedValue({ id: 'ver-1', masterId: 'm-1' });
  mockDrafts.mockResolvedValue({ data: [], total: 0, page: 1, limit: 5 });
  mockSearch.mockImplementation(
    async ({ q, unlinked, limit, offset }: Query) => {
      const found = SKUS.filter(
        (sku) =>
          (!q || sku.name.includes(q)) && !(unlinked && sku.id === LINKED)
      );

      return {
        items: found.slice(offset, offset + limit),
        total: found.length,
        limit,
        offset,
        ...(q && { q }),
      };
    }
  );
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
});

afterEach(() => {
  cleanup();
  client.clear();
});

it.each([
  [/^창고에 있는 상품/, '창고에서 어떤 상품을 팔까요?'],
  [/^창고에 없는 상품/, '상품 이름을 써 주세요'],
  [/^비슷한 상품 복사/, '어떤 상품을 복사할까요?'],
])('%s 를 누르면 그 단계만 보이고, 돌아오면 그 카드로 간다', (name, title) => {
  mount();
  fireEvent.click(card(name));

  expect(screen.getByText(title)).toBeTruthy();
  expect(document.activeElement?.tagName).toBe('INPUT');
  expect(screen.queryByText('상품을 어떻게 등록할까요?')).toBeNull();
  expect(screen.queryByText('쓰던 상품 이어 쓰기')).toBeNull();

  fireEvent.click(back()!);

  expect(screen.getByText('상품을 어떻게 등록할까요?')).toBeTruthy();
  expect(document.activeElement).toBe(card(name));
});

it('검색어가 없으면 연결 안 된 재고만, 있으면 전체에서 찾는다', async () => {
  mount();
  expect(mockSearch).not.toHaveBeenCalled();
  fireEvent.click(card(/^창고에 있는 상품/));

  expect(screen.getByText('아직 상품으로 안 만든 재고')).toBeTruthy();
  expect(await screen.findByText(/이름을 쓰면 더 찾을 수 있어요/)).toBeTruthy();
  expect(mockSearch).toHaveBeenLastCalledWith({
    unlinked: true,
    limit: 20,
    offset: 0,
  });

  search('글루');
  await waitFor(() =>
    expect(mockSearch).toHaveBeenLastCalledWith({
      q: '글루',
      sortBy: 'code',
      sortOrder: 'asc',
      limit: 20,
      offset: 0,
    })
  );
  expect(screen.queryByText('아직 상품으로 안 만든 재고')).toBeNull();
});

it('묶음을 누르면 안 보이는 옵션까지 고르고, 다시 누르면 모두 뺀다', async () => {
  mount();
  fireEvent.click(card(/^창고에 있는 상품/));
  fireEvent.click(await screen.findByRole('checkbox', { name: /G3$/ }));
  const group = await gelGroup();

  expect(group.getAttribute('aria-checked')).toBe('mixed');
  expect(screen.queryByRole('checkbox', { name: /G20$/ })).toBeNull();

  fireEvent.click(group);
  expect(await screen.findByText('고른 재고 21개')).toBeTruthy();
  expect(mockSearch).toHaveBeenLastCalledWith(
    expect.objectContaining({ q: '젤', unlinked: true })
  );
  expect(screen.queryByLabelText(/젤 네일.* 빼기/)).toBeNull();
  expect(screen.getByText('옵션 21개짜리 상품 1개를 만들어요.')).toBeTruthy();
  expect(group.getAttribute('aria-checked')).toBe('true');

  fireEvent.click(group);
  expect(screen.queryByText(/^고른 재고/)).toBeNull();
});

it('검색한 목록의 묶음은 이미 연결된 옵션도 고른다', async () => {
  mount();
  fireEvent.click(card(/^창고에 있는 상품/));
  search('젤');
  await screen.findByText('찾은 23개 모두 고르기');
  fireEvent.click(await gelGroup());

  expect(await screen.findByText('고른 재고 22개')).toBeTruthy();
});

it('묶음이 500개를 넘으면 고르지 않고 알린다', async () => {
  const many = Array.from({ length: 501 }, (_, index) => ({
    id: `m-${index}`,
    name: `젤 [${index}]`,
    code: `M${index}`,
  }));
  mockSearch.mockImplementation(async ({ q, limit, offset }: Query) => ({
    items: many.slice(offset, offset + limit),
    total: many.length,
    q,
  }));
  mount();
  fireEvent.click(card(/^창고에 있는 상품/));
  const group = await gelGroup();
  fireEvent.click(group);

  expect(group.disabled).toBe(true);
  await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1));
  expect(screen.queryByText(/^고른 재고/)).toBeNull();
  expect(group.disabled).toBe(false);
});

it('없는 재고면 검색어를 이름에 채우기만 하고, 다음을 눌러야 만든다', async () => {
  mount();
  fireEvent.click(card(/^창고에 있는 상품/));
  search('없는 상품');
  fireEvent.click(await screen.findByText('이 이름으로 새로 쓰기'));
  const field = screen.getByLabelText<HTMLInputElement>(/^상품명/);

  expect(field.value).toBe('없는 상품');
  fireEvent.blur(field);
  await wait(1300);
  expect(mockCreate).not.toHaveBeenCalled();
  expect(back()).toBeTruthy();

  fireEvent.click(screen.getByText('다음'));
  await waitFor(() => expect(mockReplace).toHaveBeenCalledTimes(1));
  expect(mockCreate).toHaveBeenCalledTimes(1);
  expect(back()).toBeNull();
  expect(takeSeed('ver-1')).toEqual({
    name: '없는 상품',
    skus: [],
    values: [],
  });
});

it('고른 재고는 돌아갔다 와도 남고, 그 재고로 만든다', async () => {
  mount();
  fireEvent.click(card(/^창고에 있는 상품/));
  expect(screen.getByText<HTMLButtonElement>('상품 만들기').disabled).toBe(
    true
  );
  search('글루');
  fireEvent.click(await screen.findByRole('checkbox', { name: /B1$/ }));
  fireEvent.click(back()!);
  fireEvent.click(card(/^창고에 있는 상품/));

  expect(screen.getByText('고른 재고 1개')).toBeTruthy();
  expect(screen.getByText('옵션 없는 상품 1개를 만들어요.')).toBeTruthy();
  const make = screen.getByText<HTMLButtonElement>('상품 만들기');
  await waitFor(() => expect(make.disabled).toBe(false));
  fireEvent.click(make);
  await waitFor(() => expect(mockReplace).toHaveBeenCalledTimes(1));
  expect(takeSeed('ver-1')).toMatchObject({
    name: '글루',
    skus: [{ id: 'glue' }],
  });
});

it('이름 없는 쓰던 상품도 옵션 수와 사진으로 가려 볼 수 있다', async () => {
  const draft: MyDraftListItem = {
    masterId: 'm-1',
    versionId: 'v-1',
    name: '새 상품',
    thumbnail: null,
    brand: null,
    productType: 'regular_sale',
    status: 'draft',
    createdAt: '2026-12-01T00:00:00Z',
    updatedAt: '2026-12-02T00:00:00Z',
  };
  mockDrafts.mockResolvedValue({
    data: [
      { ...draft, optionCount: 0 },
      {
        ...draft,
        versionId: 'v-2',
        name: '새 상품 (복사)',
        thumbnail: 'file-1',
        optionCount: 3,
      },
      { ...draft, versionId: 'v-3', name: '젤' },
    ],
    total: 3,
    page: 1,
    limit: 5,
  });
  mount();
  const list = await screen.findByRole('list', { name: '쓰던 상품' });
  const texts = [...list.querySelectorAll('li')].map((li) => li.textContent);

  expect(texts[0]).toMatch(/^이름 없는 상품옵션 없음 · 사진 없음/);
  expect(texts[1]).toMatch(/^이름 없는 상품 \(복사\)옵션 3개 · 사진 있음/);
  expect(texts[2]).toMatch(/^젤사진 없음/);
});
