import type { TabKey } from './keys';

/** 탭이 그리는 경로. 리터럴 유니온이라 앱 라우트에 없는 경로를 적으면 <Link> 에서 타입 에러가 난다. */
export type StationPath =
  | '/'
  | '/outbound'
  | '/outbound/batches'
  | '/inbound/quick'
  | '/putaway'
  | '/putaway/location-labels'
  | '/returns/putaway'
  | '/movement'
  | '/stocktaking'
  | '/inventory'
  | '/inventory/manufacture'
  | '/customer-returns';

export interface StationSection {
  label: string;
  to: StationPath;
}

export interface StationTab {
  key: TabKey;
  label: string;
  to: StationPath;
  /** 이 탭에 속하는 경로 접두어 */
  owns: readonly string[];
}

/** 기능키 F1~F7 이 가는 곳. 화면 메뉴(menu.ts)와 따로 둔다 — 현장 습관과 출력해 둔 명령 바코드가 이 경로를 가리킨다. */
export const STATION_TABS: readonly StationTab[] = [
  { key: 'F1', label: '출고 검수', to: '/outbound', owns: ['/outbound'] },
  {
    key: 'F2',
    label: '배치 현황',
    to: '/outbound/batches',
    owns: ['/outbound/batches'],
  },
  { key: 'F3', label: '입고', to: '/inbound/quick', owns: ['/inbound'] },
  {
    key: 'F4',
    label: '적치·이동',
    to: '/putaway',
    owns: ['/putaway', '/returns/putaway', '/movement'],
  },
  { key: 'F5', label: '실사', to: '/stocktaking', owns: ['/stocktaking'] },
  { key: 'F6', label: '재고 조회', to: '/inventory', owns: ['/inventory'] },
  {
    key: 'F7',
    label: '반품',
    to: '/customer-returns',
    owns: ['/customer-returns'],
  },
];

const within = (pathname: string, prefix: string) =>
  pathname === prefix || pathname.startsWith(`${prefix}/`);

/** 경로가 속한 탭 — 가장 긴 접두어가 이긴다(`/outbound/batches` 는 F2, `/outbound/simple/…` 는 F1). 설정·진단은 null. */
export function activeTabOf(pathname: string): StationTab | null {
  let best: { tab: StationTab; length: number } | null = null;
  for (const tab of STATION_TABS)
    for (const prefix of tab.owns)
      if (
        within(pathname, prefix) &&
        (best === null || prefix.length > best.length)
      )
        best = { tab, length: prefix.length };
  return best?.tab ?? null;
}
