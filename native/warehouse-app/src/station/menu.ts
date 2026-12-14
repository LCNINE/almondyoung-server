import type { StationPath } from './tabs';

export interface StationSection {
  label: string;
  to: StationPath;
  /** to 말고도 이 하위 탭으로 치는 경로 접두어 */
  owns?: readonly string[];
}

export type MenuKey = 'home' | 'out' | 'in' | 'ret' | 'stock' | 'loc';

export interface StationMenuItem {
  key: MenuKey;
  label: string;
  to: StationPath;
  /** 이 메뉴에 속하는 경로 접두어. 가장 긴 접두어가 이긴다 */
  owns: readonly string[];
  /** 시안에 없는 기존 화면을 그 메뉴 안에서 오가는 하위 탭 */
  sections: readonly StationSection[];
}

export const STATION_MENU: readonly StationMenuItem[] = [
  { key: 'home', label: '홈', to: '/', owns: ['/'], sections: [] },
  {
    key: 'out',
    label: '출고',
    to: '/outbound',
    owns: ['/outbound'],
    sections: [
      { label: '출고 검수', to: '/outbound' },
      { label: '배치 현황', to: '/outbound/batches' },
    ],
  },
  {
    key: 'in',
    label: '입고',
    to: '/inbound',
    owns: ['/inbound', '/putaway'],
    sections: [
      { label: '입고', to: '/inbound' },
      { label: '적치', to: '/putaway' },
    ],
  },
  {
    key: 'ret',
    label: '반품',
    to: '/customer-returns',
    owns: ['/customer-returns', '/returns/putaway'],
    sections: [
      { label: '반품', to: '/customer-returns' },
      { label: '선반 복귀', to: '/returns/putaway' },
    ],
  },
  {
    key: 'stock',
    label: '재고',
    to: '/inventory',
    owns: ['/inventory', '/movement', '/stocktaking'],
    sections: [
      { label: '재고 조회', to: '/inventory' },
      { label: '재고 이동', to: '/movement' },
      { label: '실사', to: '/stocktaking' },
      { label: '제조 완료', to: '/inventory/manufacture' },
    ],
  },
  {
    key: 'loc',
    label: '로케이션',
    to: '/locations',
    owns: ['/locations', '/putaway/location-labels'],
    sections: [
      { label: '로케이션', to: '/locations' },
      { label: '라벨 출력', to: '/putaway/location-labels' },
    ],
  },
];

const within = (pathname: string, prefix: string) =>
  pathname === prefix || (prefix !== '/' && pathname.startsWith(`${prefix}/`));

export function activeMenuOf(pathname: string): StationMenuItem | null {
  let best: { item: StationMenuItem; length: number } | null = null;
  for (const item of STATION_MENU)
    for (const prefix of item.owns)
      if (
        within(pathname, prefix) &&
        (best === null || prefix.length > best.length)
      )
        best = { item, length: prefix.length };

  return best?.item ?? null;
}

/** 메뉴 안에서 지금 경로가 속한 하위 탭 — 가장 긴 경로가 이긴다(`/inventory/manufacture` 는 제조 완료) */
export function activeSectionOf(
  item: StationMenuItem,
  pathname: string
): StationSection | null {
  let best: StationSection | null = null;
  let bestLength = 0;
  for (const s of item.sections)
    for (const prefix of [s.to, ...(s.owns ?? [])])
      if (within(pathname, prefix) && prefix.length > bestLength) {
        best = s;
        bestLength = prefix.length;
      }

  return best;
}
