import { describe, expect, it } from 'vitest';
import { STATION_TABS, activeTabOf } from './tabs';

describe('activeTabOf — 가장 긴 접두어가 이긴다', () => {
  it.each([
    ['/outbound', 'F1'],
    ['/outbound/simple/s-1', 'F1'],
    ['/outbound/withdraw/s-1', 'F1'],
    ['/outbound/batches', 'F2'],
    ['/inbound', 'F3'],
    ['/inbound/purchase-orders/po-1', 'F3'],
    ['/inbound/quick', 'F3'],
    ['/inbound/history', 'F3'],
    ['/putaway', 'F4'],
    ['/putaway/location-labels', 'F4'],
    ['/returns/putaway', 'F4'],
    ['/movement', 'F4'],
    ['/stocktaking/s-1/variances', 'F5'],
    ['/inventory', 'F6'],
    ['/inventory/manufacture', 'F6'],
    ['/inventory/sku-1/adjust', 'F6'],
    ['/customer-returns', 'F7'],
  ])('%s → %s', (path, key) => {
    expect(activeTabOf(path)?.key).toBe(key);
  });

  it.each([
    '/',
    '/settings',
    '/diagnostics',
    '/station/command-sheet',
    '/outboundx',
    '/returns',
  ])('%s 는 어느 탭도 아니다', (path) => {
    expect(activeTabOf(path)).toBeNull();
  });
});

describe('STATION_TABS', () => {
  it('F1~F7 순서, 각 탭의 첫 경로는 자기 탭에 속한다', () => {
    expect(STATION_TABS.map((t) => t.key)).toEqual([
      'F1',
      'F2',
      'F3',
      'F4',
      'F5',
      'F6',
      'F7',
    ]);
    expect(STATION_TABS.find((t) => t.key === 'F3')).toMatchObject({
      to: '/inbound/quick',
      owns: ['/inbound'],
    });
    expect(STATION_TABS.at(-1)).toMatchObject({
      key: 'F7',
      label: '반품',
      to: '/customer-returns',
    });
    for (const tab of STATION_TABS)
      expect(activeTabOf(tab.to)?.key).toBe(tab.key);
  });
});
