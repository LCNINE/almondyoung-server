import { describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import { renderHook } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { SessionProvider } from '../app/session-context';
import type { Session } from '../core/auth/session';
import { ApiClientProvider } from '../core/data/ApiClientProvider';
import type { ApiClient } from '../core/data/httpClient';
import { pickAdjustLocation, stockGroupsPath, useSetSafetyStock } from './api';

const session: Session = {
  bootstrap: async () => {},
  isAuthenticated: () => true,
  getAccessToken: async () => 'tok',
  login: async () => {},
  logout: async () => {},
  subscribe: () => () => {},
};

const row = (locationId: string, stockState = 'ON_HAND', quantity = 1) => ({
  locationId,
  locationCode: locationId,
  stockState,
  quantity,
});

describe('stockGroupsPath', () => {
  it('빈 검색어와 빈 표기 방식은 보내지 않는다', () => {
    expect(
      stockGroupsPath({
        warehouseId: 'w',
        search: ' ',
        queue: [],
        page: 1,
        limit: 20,
      })
    ).toBe('/inventory/stocks/summary/by-group?warehouseId=w&page=1&limit=20');
  });

  it('검색어와 표기 방식을 쉼표로 묶어 보낸다', () => {
    const path = stockGroupsPath({
      warehouseId: 'w',
      search: '펜슬',
      queue: ['unshipped', 'below_safety_stock'],
      page: 2,
      limit: 20,
    });

    expect(path).toContain('search=%ED%8E%9C%EC%8A%AC');
    expect(path).toContain('queue=unshipped%2Cbelow_safety_stock');
    expect(path).toContain('page=2');
  });

  it('검색 기준·두 번째 키워드·옵션 검색은 넣은 값만 붙인다', () => {
    const params = new URLSearchParams(
      stockGroupsPath({
        warehouseId: 'w',
        search: '펜슬',
        searchBy: 'name',
        search2: ' ',
        searchBy2: 'barcode',
        optionSearch: '화이트',
        optionSearch2: '',
        queue: ['negative', 'no_unshipped'],
        page: 1,
        limit: 20,
      }).split('?')[1]
    );

    expect(params.get('searchBy')).toBe('name');
    expect(params.get('optionSearch')).toBe('화이트');
    expect(params.get('queue')).toBe('negative,no_unshipped');
    expect(params.has('search2')).toBe(false);
    expect(params.has('searchBy2')).toBe(false);
    expect(params.has('optionSearch2')).toBe(false);
  });

  it('두 번째 키워드는 기준과 함께 보내고 통합검색 기준은 생략한다', () => {
    const params = new URLSearchParams(
      stockGroupsPath({
        warehouseId: 'w',
        searchBy: 'all',
        search2: 'C-03',
        searchBy2: 'location',
        optionSearch2: '블랙',
        queue: [],
        page: 1,
        limit: 20,
      }).split('?')[1]
    );

    expect(params.has('search')).toBe(false);
    expect(params.has('searchBy')).toBe(false);
    expect(params.get('search2')).toBe('C-03');
    expect(params.get('searchBy2')).toBe('location');
    expect(params.get('optionSearch2')).toBe('블랙');
  });

  it('확장필터와 정렬은 고른 값만 붙인다', () => {
    const params = new URLSearchParams(
      stockGroupsPath({
        warehouseId: 'w',
        queue: [],
        ext: {
          supplierId: 's-1',
          saleStatus: 'on_sale',
          soldOut: 'partial',
          registeredFrom: '2026-12-01',
          registeredTo: '',
          restockTo: '2026-12-31',
        },
        sort: 'unshipped_desc',
        optionSort: 'barcode_asc',
        page: 1,
        limit: 20,
      }).split('?')[1]
    );

    expect(params.get('supplierId')).toBe('s-1');
    expect(params.get('saleStatus')).toBe('on_sale');
    expect(params.get('soldOut')).toBe('partial');
    expect(params.get('registeredFrom')).toBe('2026-12-01');
    expect(params.has('registeredTo')).toBe(false);
    expect(params.has('restockFrom')).toBe(false);
    expect(params.get('restockTo')).toBe('2026-12-31');
    expect(params.get('sort')).toBe('unshipped_desc');
    expect(params.get('optionSort')).toBe('barcode_asc');
  });
});

describe('pickAdjustLocation', () => {
  it('재고 위치가 한 곳이면 그 위치에 반영한다', () => {
    expect(pickAdjustLocation([row('a'), row('b', 'DEFECT')], 'base')).toEqual({
      locationId: 'a',
    });
  });

  it('재고 위치가 없으면 입고기본존에 반영한다', () => {
    expect(pickAdjustLocation([], 'base')).toEqual({ locationId: 'base' });
  });

  it('수량이 0 인 예전 위치는 세지 않는다', () => {
    expect(
      pickAdjustLocation([row('old', 'ON_HAND', 0), row('a')], 'base')
    ).toEqual({ locationId: 'a' });
    expect(pickAdjustLocation([row('old', 'ON_HAND', 0)], 'base')).toEqual({
      locationId: 'base',
    });
  });

  it('재고 위치가 여러 곳이면 막는다', () => {
    expect(pickAdjustLocation([row('a'), row('b')], 'base')).toEqual({
      error: '위치가 여러 곳이라 여기서 바꿀 수 없어요',
    });
  });

  it('위치도 입고기본존도 없으면 막는다', () => {
    expect(pickAdjustLocation([], undefined)).toEqual({
      error: '재고를 넣을 위치가 없어요. 관리자에게 문의해 주세요',
    });
  });
});

describe('useSetSafetyStock', () => {
  it('기존 보충 설정을 지키고 안전재고만 바꿔 저장한다', async () => {
    const request = vi.fn(
      async (opts: { path: string; method?: string; body?: unknown }) => {
        if (opts.path.startsWith('/replenishment/rules/skus?'))
          return {
            items: [
              {
                skuId: 'other',
                mode: 'auto',
                excludedUntil: null,
                safetyStock: 9,
                alpha: null,
                memo: null,
              },
              {
                skuId: 'sku-1',
                mode: 'excluded',
                excludedUntil: '2027-01-01',
                safetyStock: 1,
                alpha: 0.1,
                memo: '메모',
              },
            ],
          };

        return {};
      }
    );
    const client: ApiClient = {
      request: request as unknown as ApiClient['request'],
    };
    const qc = new QueryClient();
    const wrapper = ({ children }: { children: ReactNode }) => (
      <SessionProvider session={session}>
        <QueryClientProvider client={qc}>
          <ApiClientProvider client={client}>{children}</ApiClientProvider>
        </QueryClientProvider>
      </SessionProvider>
    );
    const { result } = renderHook(() => useSetSafetyStock(), { wrapper });

    await result.current.mutateAsync({
      skuId: 'sku-1',
      skuCode: 'C-1',
      safetyStock: 4,
    });

    expect(request.mock.calls[0][0].path).toBe(
      '/replenishment/rules/skus?q=C-1&limit=500'
    );
    expect(request.mock.calls[1][0]).toMatchObject({
      method: 'PUT',
      path: '/replenishment/rules/skus/sku-1',
      body: {
        mode: 'excluded',
        excludedUntil: '2027-01-01',
        alpha: 0.1,
        memo: '메모',
        safetyStock: 4,
      },
    });
  });

  it('보충 설정이 없던 옵션은 자동 모드로 만든다', async () => {
    const request = vi.fn(async (opts: { path: string }) =>
      opts.path.includes('?') ? { items: [] } : {}
    );
    const client: ApiClient = {
      request: request as unknown as ApiClient['request'],
    };
    const wrapper = ({ children }: { children: ReactNode }) => (
      <SessionProvider session={session}>
        <QueryClientProvider client={new QueryClient()}>
          <ApiClientProvider client={client}>{children}</ApiClientProvider>
        </QueryClientProvider>
      </SessionProvider>
    );
    const { result } = renderHook(() => useSetSafetyStock(), { wrapper });

    await result.current.mutateAsync({
      skuId: 'sku-1',
      skuCode: 'C-1',
      safetyStock: 0,
    });

    expect(request.mock.calls[1][0]).toMatchObject({
      body: {
        mode: 'auto',
        excludedUntil: null,
        alpha: null,
        memo: null,
        safetyStock: 0,
      },
    });
  });

  it('조회가 한도까지 차서 옵션을 못 찾으면 덮어쓰지 않는다', async () => {
    const full = Array.from({ length: 500 }, (_, i) => ({
      skuId: `x-${i}`,
      mode: 'auto',
    }));
    const request = vi.fn(async (opts: { path: string }) =>
      opts.path.includes('?') ? { items: full } : {}
    );
    const client: ApiClient = {
      request: request as unknown as ApiClient['request'],
    };
    const wrapper = ({ children }: { children: ReactNode }) => (
      <SessionProvider session={session}>
        <QueryClientProvider client={new QueryClient()}>
          <ApiClientProvider client={client}>{children}</ApiClientProvider>
        </QueryClientProvider>
      </SessionProvider>
    );
    const { result } = renderHook(() => useSetSafetyStock(), { wrapper });

    await expect(
      result.current.mutateAsync({
        skuId: 'sku-1',
        skuCode: 'C-1',
        safetyStock: 2,
      })
    ).rejects.toThrow('안정재고 설정을 찾지 못했어요');
    expect(request).toHaveBeenCalledTimes(1);
  });
});
