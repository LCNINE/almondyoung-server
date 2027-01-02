import { describe, expect, it } from 'vitest';
import { ApiError, type ApiClient } from '../../core/data/httpClient';
import { findShelfByCode } from '../../domains/warehouse/findShelf';
import { resolveFindCode } from './resolveFindCode';

function client(opts: { shelfFails?: boolean; skuFails?: boolean } = {}) {
  const paths: string[] = [];
  const api = {
    request: async ({ path }: { path: string }) => {
      paths.push(path);
      if (path.startsWith('/locations/warehouses/')) {
        if (opts.shelfFails) throw new ApiError('GET → 500', 500);

        const qs = new URLSearchParams(path.split('?')[1]);
        const system = qs.get('isSystem') !== 'false';
        const rows = [
          { id: 'loc-a', code: 'A-01-01' },
          ...(system ? [{ id: 'zone-1', code: 'IN-01' }] : []),
        ].filter((row) => row.code === qs.get('search'));

        return { items: rows, total: rows.length };
      }
      if (path.startsWith('/inventory/skus?barcode=')) {
        if (opts.skuFails) throw new ApiError('GET → 500', 500);

        return path.endsWith('8801')
          ? [
              {
                id: 's1',
                code: 'S1',
                name: '실크모',
                currentStock: 0,
                safetyStock: 0,
              },
              {
                id: 's2',
                code: 'S2',
                name: '다른 것',
                currentStock: 0,
                safetyStock: 0,
              },
            ]
          : [];
      }
      throw new Error(path);
    },
  } as unknown as ApiClient;

  return { api, paths };
}

describe('resolveFindCode', () => {
  it('선반 코드면 선반이고 상품은 찾지 않는다', async () => {
    const { api, paths } = client();

    expect(await resolveFindCode(api, 'w1', 'A-01-01')).toEqual({
      kind: 'shelf',
      id: 'loc-a',
      code: 'A-01-01',
    });
    expect(paths.some((p) => p.startsWith('/inventory/skus'))).toBe(false);
    expect(paths[0]).not.toContain('isSystem');
  });

  it('입고기본존 같은 시스템 칸도 선반으로 찾는다', async () => {
    const { api } = client();

    expect(await resolveFindCode(api, 'w1', 'IN-01')).toMatchObject({
      kind: 'shelf',
      id: 'zone-1',
    });
  });

  it('적치처럼 인자 없이 부르면 지금처럼 일반 선반만 찾는다', async () => {
    const { api, paths } = client();

    expect(await findShelfByCode(api, 'w1', 'IN-01')).toBeNull();
    expect(paths[0]).toContain('isSystem=false');
  });

  it('선반이 아니면 상품이고 여럿이면 첫 상품이다', async () => {
    const { api } = client();

    expect(await resolveFindCode(api, 'w1', '8801')).toMatchObject({
      kind: 'sku',
      item: { id: 's1' },
    });
  });

  it('둘 다 아니면 none', async () => {
    const { api } = client();

    expect(await resolveFindCode(api, 'w1', 'nope')).toEqual({ kind: 'none' });
  });

  it('선반 조회가 실패하면 상품으로 넘기지 않는다', async () => {
    const { api, paths } = client({ shelfFails: true });

    expect(await resolveFindCode(api, 'w1', '8801')).toEqual({
      kind: 'failed',
      step: 'shelf',
    });
    expect(paths.some((p) => p.startsWith('/inventory/skus'))).toBe(false);
  });

  it('상품 조회가 실패하면 그렇게 알린다', async () => {
    const { api } = client({ skuFails: true });

    expect(await resolveFindCode(api, 'w1', '8801')).toEqual({
      kind: 'failed',
      step: 'sku',
    });
  });
});
