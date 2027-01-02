import { describe, expect, it } from 'vitest';
import { activeWorkTab, WORK_TABS } from './workTabs';

describe('activeWorkTab', () => {
  it.each([
    ['/outbound', 'out'],
    ['/outbound/batches', 'out'],
    ['/picking', 'out'],
    ['/inbound/quick', 'in'],
    ['/inbound/history', 'in'],
    ['/putaway', 'put'],
    ['/customer-returns', 'ret'],
    ['/inventory/abc', 'find'],
    ['/locations', 'find'],
    ['/movement', 'find'],
    ['/putaway/location-labels', null],
    ['/stocktaking', null],
    ['/settings', null],
  ])('%s 는 %s', (path, key) => {
    expect(activeWorkTab(path)).toBe(key);
  });

  it('다섯 일은 이 순서', () => {
    expect(WORK_TABS.map((tab) => tab.label)).toEqual([
      '출고',
      '입고',
      '적치',
      '반품',
      '찾기',
    ]);
  });
});
