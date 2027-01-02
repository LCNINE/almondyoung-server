import type { StationPath } from './tabs';

export type WorkTabKey = 'out' | 'in' | 'put' | 'ret' | 'find';

export interface WorkTab {
  key: WorkTabKey;
  label: string;
  to: StationPath;
  owns: readonly string[];
}

export const WORK_TABS: readonly WorkTab[] = [
  {
    key: 'out',
    label: '출고',
    to: '/outbound',
    owns: ['/outbound', '/picking', '/packing', '/shipments'],
  },
  { key: 'in', label: '입고', to: '/inbound/quick', owns: ['/inbound'] },
  { key: 'put', label: '적치', to: '/putaway', owns: ['/putaway'] },
  {
    key: 'ret',
    label: '반품',
    to: '/customer-returns',
    owns: ['/customer-returns'],
  },
  {
    key: 'find',
    label: '찾기',
    to: '/inventory',
    owns: ['/inventory', '/locations', '/movement'],
  },
];

const EXCLUDED = ['/putaway/location-labels', '/inventory/manufacture'];

const within = (pathname: string, prefix: string) =>
  pathname === prefix || pathname.startsWith(`${prefix}/`);

export function activeWorkTab(pathname: string): WorkTabKey | null {
  if (EXCLUDED.some((prefix) => within(pathname, prefix))) return null;

  let best: { key: WorkTabKey; length: number } | null = null;
  for (const tab of WORK_TABS)
    for (const prefix of tab.owns)
      if (
        within(pathname, prefix) &&
        (best === null || prefix.length > best.length)
      )
        best = { key: tab.key, length: prefix.length };

  return best?.key ?? null;
}
