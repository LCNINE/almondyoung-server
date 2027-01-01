// DB·파일을 읽지 않는 판정 규칙. 여기만 유닛 테스트한다(rules.spec.ts).
import { PERMISSION_CATALOG } from '../../../libs/authorization/src/permissions/permission-catalog';
import { readShelfCode } from '../../../apps/core/src/modules/inventory/core/shelf-code-reading';
import type {
  ShelfKeepReason,
  ShelfMoveVerdict,
} from '../../../apps/core/src/modules/inventory/core/shelf-move-verdict';

/** 카탈로그가 «첫 등록 때» 그 역할에 주게 적어 둔 권한 키. 라이브 부여의 기대값이다. */
export function catalogGrantsFor(role: string): string[] {
  return PERMISSION_CATALOG.filter((p) => (p.grantOnFirstRegistration as readonly string[]).includes(role))
    .map((p) => p.key)
    .sort();
}

/** 기대 권한 중 라이브에 없는 것. */
export function missingGrants(expected: readonly string[], granted: readonly string[]): string[] {
  const have = new Set(granted);
  return expected.filter((key) => !have.has(key));
}

/** 자리표시 값인가 — 없음·빈 값·'1'·dummy 포함. 정의는 여기 한 곳이다. */
export function isPlaceholderValue(value: string | undefined): boolean {
  return value === undefined || value === '' || value === '1' || value.includes('dummy');
}

/**
 * sst shell 이 링크한 Secret 의 값. `SST_RESOURCE_<name>` 가 없으면 null(shell 밖이라 못 잰다).
 * 값 JSON 의 `value` 필드를 읽는다 — SST_RESOURCE_Db 사용례에서 추정한 모양이고 라이브 실측 전이다.
 */
export function linkedSecretValue(name: string, env: NodeJS.ProcessEnv = process.env): string | null | undefined {
  const raw = env[`SST_RESOURCE_${name}`];
  if (!raw) return null;
  const parsed: unknown = JSON.parse(raw);
  if (typeof parsed === 'object' && parsed !== null && 'value' in parsed && typeof parsed.value === 'string')
    return parsed.value;
  return undefined;
}

/**
 * channel-capabilities.ts 에서 채널 블록의 `inventory` 축이 manual 인가.
 * 블록 경계는 «`  <채널>: {` 부터 다음 최상위 채널 키까지»로 잡는다 — 파일 모양이 바뀌면 이 함수도 바꾼다.
 */
export function channelInventoryIsManual(capabilitiesText: string, channel: string): boolean {
  const start = capabilitiesText.indexOf(`\n  ${channel}: {`);
  if (start < 0) return false;
  const rest = capabilitiesText.slice(start + 1);
  const next = rest.slice(1).search(/\n {2}['a-z0-9]+['"]?: \{/);
  const block = next < 0 ? rest : rest.slice(0, next + 1);
  return /inventory:\s*\{\s*kind:\s*'manual'/.test(block);
}

/**
 * services.ts 의 `MARKET_STOCK_ACT_CHANNELS` 에 든 채널 — 마켓에 재고를 실제로 보내는 채널이다(#1246).
 * 키를 못 찾으면 꺼진 것으로 본다.
 */
export function marketStockActChannels(servicesText: string): string[] {
  const list = /^\s*MARKET_STOCK_ACT_CHANNELS:\s*'([^']*)'/m.exec(servicesText)?.[1] ?? '';
  return list
    .split(',')
    .map((name) => name.trim())
    .filter((name) => name !== '');
}

/** adapter.module.ts 의 주문 수집 source 배열에 그 클래스가 배선돼 있나. */
export function orderSourceWired(adapterModuleText: string, sourceClass: string): boolean {
  return new RegExp(`createOrderProvider\\(\\s*\\w+\\s*,\\s*translator\\s*\\)`).test(adapterModuleText)
    ? new RegExp(`inject:\\s*\\[[^\\]]*\\b${sourceClass}\\b`).test(adapterModuleText)
    : false;
}

/**
 * «로케이션 2»(#1236) — 입고기본존에 재고가 있는 SKU 마다 판정을 두 번 받는다: 고쳐 읽기 규칙 없이(이동 스크립트 기본값),
 * 규칙을 다 켜고. 두 목록은 같은 순서의 SKU 쌍이다. 판정 스크립트는 신선도 기준을 모르므로 stale 은 0 으로 나온다.
 */
export function shelfMoveSummary(
  verdicts: readonly ShelfMoveVerdict[],
  verdictsAllRules: readonly ShelfMoveVerdict[],
): { move: number; byReason: Record<ShelfKeepReason, number>; unlockedByRules: number } {
  if (verdicts.length !== verdictsAllRules.length)
    throw new Error('판정 목록 두 개의 길이가 다르다 — SKU 마다 한 쌍이어야 한다');
  const byReason: Record<ShelfKeepReason, number> = {
    'no-position': 0,
    stale: 0,
    unreadable: 0,
    unconfirmed: 0,
    'no-location': 0,
    elsewhere: 0,
  };
  let move = 0;
  let unlockedByRules = 0;
  verdicts.forEach((v, i) => {
    if (v.kind === 'move') move += 1;
    else {
      byReason[v.reason] += 1;
      if (verdictsAllRules[i].kind === 'move') unlockedByRules += 1;
    }
  });
  return { move, byReason, unlockedByRules };
}

/**
 * 선반 위치 텍스트가 로케이션으로 이어지나 (#1235). 로케이션 만들기 스크립트와 같은 고쳐 읽기(readShelfCode)를 쓴다 —
 * 원문을 그대로 비교하면 CC-4-1 같은 텍스트가 CC-04-01 로케이션이 생겨도 영원히 «없음»이다.
 * 꼴에 안 맞는 텍스트(exception)는 사람이 정할 몫이라 «없음»과 따로 센다.
 */
export function shelfCodeLinks(
  shelfCodes: readonly string[],
  locationCodes: readonly string[],
): { linked: number; unlinked: string[]; exceptions: string[] } {
  const have = new Set(locationCodes);
  const out = { linked: 0, unlinked: [] as string[], exceptions: [] as string[] };
  for (const raw of shelfCodes) {
    const reading = readShelfCode(raw);
    if (reading.kind === 'exception') out.exceptions.push(raw);
    else if (have.has(reading.code)) out.linked += 1;
    else out.unlinked.push(raw);
  }
  return out;
}

// ── Medusa 예약 투영 축 (#1247) ─────────────────────────────────────────────────────────────

/** 마지막으로 끝까지 돈(applied·halted) 대사 회차가 이보다 오래전이면 크론(매일 04:30 KST)이 멎었거나 매번 건너뛴다. */
export const RECONCILE_STALE_HOURS = 26;

export type AxisFinding = { level: 'ok' | 'bad' | 'info'; msg: string; fix?: string };

export interface ReservationAxisInput {
  phase: 'before' | 'after';
  /** channel_adapter.reservation_projection_settings.cutover_at */
  cutoverAt: Date | null;
  openHalted: number;
  /** 마지막으로 끝까지 돈(applied·halted) 회차의 finished_at — skipped 는 «돌았다»가 아니다. 없으면 null. */
  lastFinishedAt: Date | null;
  /** 마지막 회차가 아직 도는 중이면 true — 오래된 finished_at 으로 세지 않는다. */
  lastRunning: boolean;
  now: Date;
  /** T 이후 주문 중 «Medusa 예약 ≠ 목표» 로 센 줄 수. */
  mismatches: number;
}

/** 투영 축의 판정. DB 를 읽지 않는다 — 입력은 호출자가 모아 온다. */
export function reservationAxisFindings(i: ReservationAxisInput): AxisFinding[] {
  const out: AxisFinding[] = [];
  if (!i.cutoverAt) {
    if (i.phase === 'after')
      out.push({
        level: 'bad',
        msg: '--after-cutover 인데 예약 투영 전환 시각 T 가 비어 있다 — 투영이 아무 것도 쓰지 않는다',
        fix: 'set-reservation-cutover --at T --apply (#1247)',
      });
    else out.push({ level: 'info', msg: '예약 투영 T 가 비어 있다 — 투영은 쉬는 중(컷오버 전 정상)' });
    return out;
  }
  out.push({ level: 'info', msg: `예약 투영 T = ${i.cutoverAt.toISOString()}` });
  if (i.openHalted > 0)
    out.push({
      level: 'bad',
      msg: `열린 멈춘(halted) 대사 회차 ${i.openHalted}건`,
      fix: '/order/channel-mismatches 의 Medusa 예약 대사 멈춤 섹션에서 확인하고 고치기 또는 사유 종결 (#1247)',
    });
  else out.push({ level: 'ok', msg: '열린 멈춘 대사 회차 0' });

  if (!i.lastFinishedAt && !i.lastRunning)
    out.push({
      level: 'bad',
      msg: '대사 회차가 한 번도 끝까지 돌지 않았다(applied·halted 0 — skipped 만 있거나 없음)',
      fix: 'channel-adapter 대사 크론·로그와 회차의 error 확인 (#1247)',
    });
  else if (i.lastFinishedAt) {
    const hours = (i.now.getTime() - i.lastFinishedAt.getTime()) / 3_600_000;
    if (hours > RECONCILE_STALE_HOURS)
      out.push({
        level: 'bad',
        msg: `마지막으로 끝까지 돈 대사 회차가 ${hours.toFixed(1)}시간 전이다 (기준 ${RECONCILE_STALE_HOURS}시간) — 크론이 멎었거나 매번 건너뛴다`,
        fix: 'channel-adapter 대사 크론·로그와 skipped 회차의 error 확인 — 화면에는 강제 재실행이 없다(«확인했으니 고치기»는 멈춘 회차에만) (#1247)',
      });
    else out.push({ level: 'ok', msg: `마지막으로 끝까지 돈 대사 회차 ${hours.toFixed(1)}시간 전 종료` });
  }

  if (i.mismatches > 0)
    out.push({
      level: 'bad',
      msg: `T 이후 주문의 «Medusa 예약 ≠ 목표» ${i.mismatches}줄`,
      fix: '다음 대사(매일 04:30 KST)가 고친다 — 한도를 넘어 멈추면 /order/channel-mismatches 의 멈춘 회차에서 «확인했으니 고치기» (#1247)',
    });
  else out.push({ level: 'ok', msg: 'T 이후 주문의 Medusa 예약 ≠ 목표 0' });
  return out;
}

export interface RecountLine {
  lineItemId: string;
  ordered: number;
  canceledBeforeShipment: number;
  /** 구성 SKU 의 출고·예약이 아직 하나도 없는 줄만 recount 에 들어오므로 heldUnits 는 0 이다. */
  current: number;
}

/**
 * 목표를 앱과 같은 함수로 다시 세어 현재 예약과 다른 줄. `target` 은 주입한다(= reservationTarget) —
 * 공식을 이 파일에 복사하지 않는다.
 */
export function reservationMismatches(
  lines: readonly RecountLine[],
  target: (line: { demand: number; heldUnits: number }) => number,
): RecountLine[] {
  return lines.filter((l) => target({ demand: l.ordered - l.canceledBeforeShipment, heldUnits: 0 }) !== l.current);
}

/** 예정일 지난 열린 선적의 안내 문구. 컷오버 전엔 T 전 도착분일 수 있고, 뒤엔 날짜를 고치거나 닫는다(설계 §13). */
export function overdueShipmentFix(phase: 'before' | 'after'): string {
  return phase === 'before'
    ? 'T 전 도착분이면 셀메이트로 받은 뒤 사유 «셀메이트로 받음» 으로 닫는다'
    : '예정일을 고치거나 닫는다';
}

export type ReconcileFacts = {
  tablesExist: boolean;
  initCutoverAt: Date | null;
  /** undefined = channel_adapter 를 못 읽음, null = 읽었는데 T 가 비어 있음 */
  adapterCutoverAt: Date | null | undefined;
  openRunCreatedAt: Date | null;
  pairRows: number;
  unpaired: { optionSerial: string; reason: string }[];
  carry: { optionSerial: string; skuCode: string; carry: number }[];
};

export type Verdict = { level: 'ok' | 'bad' | 'dayOf' | 'info'; msg: string; fix?: string };

/**
 * 셀메이트 재고 sync 가 «금지선» 뒤에 돌았나 (#1251). sync-stock 은 절대값이라 한 번만 더 돌아도 core 원장을 되돌린다.
 *
 * 금지선은 T 가 아니라 저녁 맞추기 init 이다. 당일 순서가 «CSV 스냅샷 → 마지막 sync → init» 이고 T ≥ 스냅샷(#1247)이라,
 * 마지막 sync 는 정상 컷오버에서도 T 뒤에 찍힌다 — T 와 비교하면 매번 빨갛다(11-19 로컬 리허설).
 * init 이 생긴 뒤엔 sync-stock 이 스스로 거절하므로, init 뒤 sync 는 가드를 우회한 사고다.
 * init 이 없으면 마지막 실행과 사고를 가를 수 없어 T 로 보수적으로 본다.
 */
export function judgeSellmateSyncAfterCutover(i: {
  cutoverAt: Date | null;
  lastSyncAt: Date | null;
  initAt: Date | null;
}): Verdict | null {
  if (!i.cutoverAt) return null;
  if (i.initAt) {
    if (i.lastSyncAt && i.lastSyncAt > i.initAt)
      return {
        level: 'bad',
        msg: `셀메이트 재고 sync 가 저녁 맞추기 init(${i.initAt.toISOString()}) 뒤(${i.lastSyncAt.toISOString()})에 돌았다 — 원장이 셀메이트 값으로 덮였다`,
        fix: '즉시 sync 를 멈추고, 그 뒤의 앱 출고·입고분을 원장과 대조한다 (#1251 런북)',
      };
    return { level: 'ok', msg: `저녁 맞추기 init(${i.initAt.toISOString()}) 뒤 셀메이트 재고 sync 없음` };
  }
  if (i.lastSyncAt && i.lastSyncAt > i.cutoverAt)
    return {
      level: 'bad',
      msg: `셀메이트 재고 sync 가 컷오버 시각 뒤(${i.lastSyncAt.toISOString()})에 돌았는데 저녁 맞추기 init 이 없다 — 마지막 실행인지 사고인지 가를 수 없다`,
      fix: '마지막 sync 였으면 런북 §4-4 evening-reconcile init 을 먼저 한다. 그 뒤에도 돌았으면 sync 를 멈추고 원장을 대조한다 (#1251 런북)',
    };
  return { level: 'ok', msg: '컷오버 시각 뒤 셀메이트 재고 sync 없음' };
}

const RECONCILE_CMD = 'WITH_MEDUSA=1 bash scripts/sellmate/run.sh live evening-reconcile';
/** 열린 회차가 이 시간을 넘기면 어제 저녁에 닫지 않은 것이다. */
const OPEN_RUN_STALE_HOURS = 24;

/**
 * 셀메이트 저녁 맞추기(#1304) 판정. 정본: scripts/sellmate/evening-reconcile.ts.
 * 기준값(init)이 있나, 그 T 가 예약 투영 T 와 같나, 열린 회차가 묵지 않았나, 짝을 못 지은 품목·이월이 있나.
 */
export function judgeReconcile(f: ReconcileFacts, now: Date): Verdict[] {
  if (!f.tablesExist)
    return [
      {
        level: 'bad',
        msg: '저녁 맞추기 테이블이 없다 — 마이그레이션이 라이브에 적용되지 않았다',
        fix: 'npm run db:migrate -- --stage live --deployment lcnine-services --yes',
      },
    ];
  const out: Verdict[] = [];

  if (!f.initCutoverAt)
    out.push({
      level: 'dayOf',
      msg: '저녁 맞추기 기준값(init)이 없다',
      fix: `${RECONCILE_CMD} init <재고 CSV> --cutover-at=<T> --sellmate-orders=<주문 목록> --own-mall-channel=<판매처> --apply`,
    });
  else {
    out.push({ level: 'ok', msg: `저녁 맞추기 기준값 T = ${f.initCutoverAt.toISOString()}` });
    if (f.adapterCutoverAt === undefined)
      out.push({ level: 'info', msg: 'channel_adapter 를 읽지 못해 기준값 T 와 예약 투영 T 를 대조하지 못했다' });
    else if (f.adapterCutoverAt?.getTime() !== f.initCutoverAt.getTime())
      out.push({
        level: 'bad',
        msg: `기준값 T(${f.initCutoverAt.toISOString()}) ≠ 예약 투영 T(${f.adapterCutoverAt?.toISOString() ?? '비어 있음'})`,
        fix: '예약 투영 T 를 기준값 T 로 고친다(#1247). init 의 T 가 틀렸다면 init 은 다시 돌 수 없으니 개발자가 DB 를 손으로 고친다 (설계 문서의 컷오버 시각 절)',
      });
    else out.push({ level: 'ok', msg: '기준값 T 가 예약 투영 T 와 같다' });
  }

  if (f.openRunCreatedAt) {
    const hours = (now.getTime() - f.openRunCreatedAt.getTime()) / 3_600_000;
    if (hours > OPEN_RUN_STALE_HOURS)
      out.push({
        level: 'bad',
        msg: `닫지 않은 회차가 ${hours.toFixed(1)}시간째 열려 있다`,
        fix: `${RECONCILE_CMD} close <새 재고 CSV> --apply`,
      });
    else out.push({ level: 'info', msg: `열린 회차가 있다(${hours.toFixed(1)}시간 전 시작) — 저녁에 close 로 닫는다` });
  } else out.push({ level: 'ok', msg: '열린 회차 없음' });

  if (f.pairRows === 0)
    out.push({
      level: 'bad',
      msg: '셀메이트 품목 짝(sellmate_item_pairs)이 비어 있다',
      fix: `${RECONCILE_CMD} pair <재고 CSV> --apply`,
    });
  else if (f.unpaired.length) {
    const byReason = new Map<string, number>();
    for (const u of f.unpaired) byReason.set(u.reason, (byReason.get(u.reason) ?? 0) + 1);
    const reasons = [...byReason].map(([k, n]) => `${k} ${n}`).join(', ');
    out.push({
      level: 'bad',
      msg: `짝을 못 지은 셀메이트 품목 ${f.unpaired.length}건 (${reasons})`,
      fix: `사유별로 바코드·SKU 를 고친 뒤 ${RECONCILE_CMD} pair <재고 CSV> --apply 를 다시 돌린다`,
    });
  } else out.push({ level: 'ok', msg: `짝 못 지은 품목 0 (짝 ${f.pairRows}행)` });

  if (f.carry.length)
    out.push({ level: 'info', msg: `이월(부족분) 품목 ${f.carry.length}건 — 실패 아님, 다음 회차가 이어받는다` });
  else out.push({ level: 'ok', msg: '이월 품목 0' });

  return out;
}
