/** @jest-environment jsdom */

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook } from '@testing-library/react';
import { createElement, type ReactNode } from 'react';
import { products } from '@/lib/api/domains';
import { matchingQueryKeys } from '../matching/query-keys';
import {
  useCopyMaster,
  useCreateMaster,
  useCreateMasterDraftVersion,
  usePublishProductVersion,
} from './mutations';
import { productQueryKeys } from './query-keys';

jest.mock('@/lib/api/domains', () => ({
  products: {
    masters: { create: jest.fn(), copy: jest.fn() },
    versions: { publish: jest.fn(), createDraft: jest.fn() },
  },
}));

const MY_DRAFTS = productQueryKeys.myDrafts({ page: 1 });
const MATCHINGS = [
  matchingQueryKeys.list({}),
  matchingQueryKeys.variantMatchingBatch(['var-1']),
  matchingQueryKeys.stockPolicy('var-1'),
];
const publishing = { masterId: 'm-1', versionId: 'ver-1' };
let client: QueryClient;

function mount<T>(useHook: () => T): T {
  const wrapper = ({ children }: { children: ReactNode }) =>
    createElement(QueryClientProvider, { client }, children);

  return renderHook(useHook, { wrapper }).result.current;
}

function staleOf(keys: readonly (readonly unknown[])[]) {
  return keys.map((queryKey) => client.getQueryState(queryKey)?.isInvalidated);
}

function refusal(code: string) {
  return Object.assign(new Error(code), {
    response: { status: 409, data: { code } },
  });
}

beforeEach(() => {
  jest.resetAllMocks();
  client = new QueryClient();

  for (const queryKey of [MY_DRAFTS, ...MATCHINGS]) {
    client.setQueryData(queryKey, {});
  }
});

it('반영하면 매칭 화면과 내 드래프트를 다시 읽게 한다', async () => {
  const { mutateAsync } = mount(usePublishProductVersion);
  await act(() => mutateAsync(publishing));

  expect(staleOf([MY_DRAFTS, ...MATCHINGS])).toEqual([true, true, true, true]);
});

it.each(['HELD_STOCK_NOT_APPLIED', 'VERSION_REPLACED'])(
  '이미 반영된 것으로 드러난 %s 에도 다시 읽게 한다',
  async (code) => {
    jest.mocked(products.versions.publish).mockRejectedValue(refusal(code));
    const { mutateAsync } = mount(usePublishProductVersion);
    await act(() => mutateAsync(publishing).catch(() => undefined));

    expect(staleOf(MATCHINGS)).toEqual([true, true, true]);
  }
);

it('반영하지 못했으면 그대로 둔다', async () => {
  jest
    .mocked(products.versions.publish)
    .mockRejectedValue(refusal('ACTIVE_VERSION_CHANGED'));
  const { mutateAsync } = mount(usePublishProductVersion);
  await act(() => mutateAsync(publishing).catch(() => undefined));

  expect(staleOf(MATCHINGS)).toEqual([false, false, false]);
});

it('새 상품을 만들면 내 드래프트를 다시 읽게 한다', async () => {
  const { mutateAsync } = mount(useCreateMaster);
  await act(() => mutateAsync());

  expect(staleOf([MY_DRAFTS])).toEqual([true]);
});

it('상품을 복사하면 내 드래프트를 다시 읽게 한다', async () => {
  const { mutateAsync } = mount(useCopyMaster);
  await act(() => mutateAsync({ masterId: 'm-1' }));

  expect(staleOf([MY_DRAFTS])).toEqual([true]);
});

it('판매 중 상품의 드래프트를 만들면 내 드래프트를 다시 읽게 한다', async () => {
  const { mutateAsync } = mount(useCreateMasterDraftVersion);
  await act(() =>
    mutateAsync({ masterId: 'm-1', dto: { parentVersionId: 'ver-1' } })
  );

  expect(staleOf([MY_DRAFTS])).toEqual([true]);
});
