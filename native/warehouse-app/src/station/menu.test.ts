import { describe, expect, it } from 'vitest';
import { STATION_MENU, activeMenuOf, activeSectionOf } from './menu';

describe('activeMenuOf', () => {
  it.each([
    ['/', 'home'],
    ['/outbound', 'out'],
    ['/outbound/batches', 'out'],
    ['/outbound/simple/s-1', 'out'],
    ['/inbound/quick', 'in'],
    ['/inbound/purchase-orders/po-1', 'in'],
    ['/putaway', 'in'],
    ['/putaway/location-labels', 'loc'],
    ['/customer-returns', 'ret'],
    ['/returns/putaway', 'ret'],
    ['/inventory', 'stock'],
    ['/inventory/sku-1/adjust', 'stock'],
    ['/movement', 'stock'],
    ['/stocktaking/s-1/variances', 'stock'],
  ])('%s → %s', (path, key) => {
    expect(activeMenuOf(path)?.key).toBe(key);
  });

  it.each(['/settings', '/diagnostics', '/station/command-sheet', '/returns'])(
    '%s 는 어느 메뉴도 아니다',
    (path) => {
      expect(activeMenuOf(path)).toBeNull();
    }
  );
});

describe('activeSectionOf', () => {
  const stock = STATION_MENU.find((m) => m.key === 'stock');

  it.each([
    ['/inventory', '재고 조회'],
    ['/inventory/sku-1', '재고 조회'],
    ['/inventory/manufacture', '제조 완료'],
    ['/inventory/manufacture/sku-1', '제조 완료'],
    ['/movement', '재고 이동'],
    ['/stocktaking/s-1', '실사'],
  ])('%s → %s', (path, label) => {
    expect(stock && activeSectionOf(stock, path)?.label).toBe(label);
  });
});

describe('activeSectionOf — 입고', () => {
  const inbound = STATION_MENU.find((m) => m.key === 'in');

  it.each([
    ['/inbound/quick', '입고'],
    ['/inbound/history', '입고'],
    ['/inbound', '입고'],
    ['/inbound/purchase-orders/po-1', '입고'],
    ['/putaway', '적치'],
  ])('%s → %s', (path, label) => {
    expect(inbound && activeSectionOf(inbound, path)?.label).toBe(label);
  });
});

describe('STATION_MENU', () => {
  it('홈·출고·입고·반품·재고·로케이션 순서, 각 메뉴의 첫 경로는 자기 메뉴에 속한다', () => {
    expect(STATION_MENU.map((m) => m.label)).toEqual([
      '홈',
      '출고',
      '입고',
      '반품',
      '재고',
      '로케이션',
    ]);
    for (const m of STATION_MENU) expect(activeMenuOf(m.to)?.key).toBe(m.key);
  });
});
