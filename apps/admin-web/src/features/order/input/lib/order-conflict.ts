import { CHANNEL } from '@/features/order/history/utils/channel-label';
import { parseServerError, record } from '@/lib/api/server-error';
import { clockText } from '../input-links';

export type ManualOrderConflict = {
  orderNo: string;
  vendorName: string | null;
  round: number | null;
  createdBy: string | null;
  createdAt: string;
};

export type ConflictText = { body: string; details: string[]; guide: string };

export const ORDER_CONFLICT_TITLE = '이미 들어온 주문이 있어요';

const MAX_DETAILS = 3;

export function manualOrderConflictOf(
  error: unknown
): ManualOrderConflict | null {
  const conflict = record(
    record(parseServerError(error).details)?.manualOrderConflict
  );

  if (
    !conflict ||
    typeof conflict.orderNo !== 'string' ||
    typeof conflict.createdAt !== 'string'
  ) {
    return null;
  }

  return {
    orderNo: conflict.orderNo,
    vendorName:
      typeof conflict.vendorName === 'string' ? conflict.vendorName : null,
    round: typeof conflict.round === 'number' ? conflict.round : null,
    createdBy:
      typeof conflict.createdBy === 'string' ? conflict.createdBy : null,
    createdAt: conflict.createdAt,
  };
}

// 한 사람이 넣은 것이 확실할 때만 이름을 부른다
function whoOf(
  conflicts: readonly (ManualOrderConflict | null)[],
  nameOf: (id: string | null) => string
): string {
  const people = new Set(conflicts.map((conflict) => conflict?.createdBy));
  const [only] = [...people];
  const name = people.size === 1 && only ? nameOf(only) : '';

  return name ? `${name}님이` : '다른 사람이';
}

function detailsOf(
  conflicts: readonly (ManualOrderConflict | null)[],
  now: Date
): string[] {
  const lines = conflicts.flatMap((conflict) =>
    conflict
      ? [
          [
            conflict.vendorName ?? CHANNEL['3pl'],
            conflict.round !== null ? `${conflict.round}차` : null,
            clockText(conflict.createdAt, now),
          ]
            .filter(Boolean)
            .join(' · '),
        ]
      : []
  );

  return [...new Set(lines)].slice(0, MAX_DETAILS);
}

export function uploadConflictText(
  conflicts: readonly (ManualOrderConflict | null)[],
  counts: { sent: number; saved: number },
  nameOf: (id: string | null) => string,
  now: Date
): ConflictText {
  return {
    body: `올린 ${counts.sent.toLocaleString('ko-KR')}건 중 ${conflicts.length.toLocaleString('ko-KR')}건은 ${whoOf(conflicts, nameOf)} 먼저 넣었어요.`,
    details: detailsOf(conflicts, now),
    guide: `겹치지 않은 ${counts.saved.toLocaleString('ko-KR')}건만 저장했어요. 같은 파일을 두 번 올리지 않았는지 확인해 주세요.`,
  };
}

export function singleConflictText(
  conflict: ManualOrderConflict | null,
  nameOf: (id: string | null) => string,
  now: Date
): ConflictText {
  return {
    body: `이 주문은 ${whoOf([conflict], nameOf)} 먼저 넣었어요.`,
    details: detailsOf([conflict], now),
    guide:
      '이 주문은 저장하지 않았어요. 같은 주문을 두 번 넣지 않았는지 확인해 주세요.',
  };
}
