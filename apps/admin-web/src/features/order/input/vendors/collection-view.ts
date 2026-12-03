import type {
  OrderCollectionStartedBy,
  OrderCollectionStatus,
} from '@/lib/api/domains/channel/order-collection.client';
import { CHANNEL } from '@/features/order/history/utils/channel-label';
import { clockText, kstClock } from '../input-links';

const STOPPED_MS = 15 * 60 * 1000;

/** 5분마다 도는 수집이 15분 넘게 확인 기록을 남기지 못한 채널 */
export function stoppedCollections(
  rows: OrderCollectionStatus[],
  now: Date
): OrderCollectionStatus[] {
  return rows.filter(
    (row) =>
      row.active !== false &&
      !row.running &&
      (row.lastRunAt === null ||
        now.getTime() - new Date(row.lastRunAt).getTime() > STOPPED_MS)
  );
}

export function stoppedText(row: OrderCollectionStatus, now: Date): string {
  return row.lastRunAt === null
    ? '주문을 확인한 기록이 없습니다.'
    : `${clockText(row.lastRunAt, now)} 이후 주문을 확인하지 못했습니다.`;
}

/** 자동 단추 아래 한 줄 */
export function lastRunText(
  row: OrderCollectionStatus | undefined,
  now: Date
): { text: string; bad: boolean } {
  if (!row) {
    return { text: '확인 중', bad: false };
  }

  if (row.active === false) {
    return { text: '비활성 판매처', bad: true };
  }

  const at = row.lastRunAt ? clockText(row.lastRunAt, now) : '';

  switch (row.status) {
    case 'never':
      return { text: '가져온 기록 없음', bad: false };
    case 'failed':
      return { text: `${at} 실패`, bad: true };
    case 'interrupted':
      return { text: `${at} 중단됨`, bad: true };
    default:
      return { text: `마지막 ${at}`, bad: false };
  }
}

/** 눌러서 시작한 가져오기가 끝났을 때 알릴 말 */
export function finishedText(row: OrderCollectionStatus): {
  text: string;
  ok: boolean;
} {
  const name = CHANNEL[row.channel] ?? row.channel;

  if (row.status === 'failed') {
    return {
      ok: false,
      text: `${name} : ${row.lastErrorMessage ?? '주문을 가져오지 못했습니다.'}`,
    };
  }

  if (row.status === 'success') {
    return { ok: true, text: `${name} : 가져오기를 마쳤습니다.` };
  }

  return {
    ok: false,
    text: `${name} : 가져오기가 중간에 끊겼습니다. 다시 눌러 주세요.`,
  };
}

const SHORT_NAME: Record<OrderCollectionStatus['channel'], string> = {
  medusa: '자사몰',
  naver: '스마트스토어',
  coupang: '쿠팡',
};

/** 수집 자동화 설명의 첫 줄. 지금 켜진 채널만 적는다 */
export function autoCollectText(
  rows: OrderCollectionStatus[] | undefined
): string {
  // 활성 여부를 하나라도 모르면 채널을 적지 않는다
  if (!rows || rows.some((row) => row.active === null)) {
    return '활성 판매처의 주문을 5분마다 자동으로 가져옵니다.';
  }

  const names = rows
    .filter((row) => row.active)
    .map((row) => SHORT_NAME[row.channel]);

  return names.length > 0
    ? `${names.join(', ')} 주문을 5분마다 자동으로 가져옵니다.`
    : '지금은 활성 판매처가 없어 자동으로 가져오지 않습니다.';
}

export type PullBusy = {
  channel: OrderCollectionStatus['channel'];
  runningSince: string | null;
  startedBy: OrderCollectionStartedBy | null;
};

export const PULL_BUSY_TITLE = '이미 주문을 가져오는 중이에요';
export const PULL_BUSY_GUIDE =
  '끝나면 가져온 주문이 이 화면에 바로 보여요. 다시 누르지 않아도 됩니다.';

/** 겹쳐 누른 사람에게 누가 언제부터 가져오는지 알린다. 누가인지 모르면 이름 없이 */
export function pullBusyText(busy: PullBusy): {
  body: string;
  details: string[];
} {
  const name = CHANNEL[busy.channel] ?? busy.channel;
  const body =
    busy.startedBy?.kind === 'user' && busy.startedBy.name
      ? `${busy.startedBy.name}님이 ${name} 주문을 가져오고 있어요.`
      : busy.startedBy?.kind === 'user'
        ? `이름을 확인할 수 없는 담당자가 ${name} 주문을 가져오고 있어요.`
        : busy.startedBy?.kind === 'cron'
          ? `자동 수집이 ${name} 주문을 가져오고 있어요.`
          : `${name} 주문을 이미 가져오고 있어요.`;

  return {
    body,
    details: busy.runningSince ? [`${kstClock(busy.runningSince)}부터`] : [],
  };
}
