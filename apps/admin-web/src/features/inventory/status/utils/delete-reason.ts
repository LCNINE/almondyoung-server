import { parseServerError } from '@/lib/api/server-error';
import { REJECTED_MESSAGE } from '@/lib/api/transport-message';
import { StockError, stockErrorText } from './stock-write';

const REASONS: Array<[string, string]> = [
  ['active stock', '재고가 남아 있어요'],
  ['product matching', '쇼핑몰 상품에 연결돼 있어요'],
  ['reservation', '주문 예약이 있어요'],
];

export function isGone(err: unknown): boolean {
  const { status, code } = parseServerError(err);

  return status === 404 && code === 'NOT_FOUND';
}

export function isUnknown(err: unknown): boolean {
  const { status } = parseServerError(err);

  return status === null || status === 408 || status >= 500;
}

export const koreanMessage = (err: unknown) =>
  err instanceof Error &&
  err.message !== REJECTED_MESSAGE &&
  /[가-힣]/.test(err.message)
    ? err.message
    : null;

export function deleteReason(err: unknown): string {
  if (err instanceof StockError) return err.message;

  if (isUnknown(err)) {
    return '응답을 받지 못해 지워졌는지 알 수 없어요. 목록을 새로 불러와 확인해 주세요';
  }

  const { status, code, message } = parseServerError(err);

  if (status === 403) return koreanMessage(err) ?? '지울 권한이 없어요';
  if (code === 'SKU_GROUP_NOT_EMPTY') {
    return '옵션이 남아 있어 상품을 지우지 않았어요';
  }

  const known = REASONS.find(([key]) => message.includes(key));

  if (known) return known[1];

  return koreanMessage(err)
    ? stockErrorText(err)
    : '서버가 거절해 지우지 못했어요. 목록을 새로 불러와 확인해 주세요';
}
