import { ConflictError } from '@app/shared';
import { eq } from 'drizzle-orm';
import { DbTx, wmsTables } from '../../inventory/schema/inventory.schema';
import { lineRemainingSql } from '../line-quantities/line-quantities.sql';
import { isCoreAddedLine } from '../lines/core-added-line';

export const SEND_EXTRA_NO_REMAINING = {
  code: 'SEND_EXTRA_NO_REMAINING',
  message: '취소되지 않고 남은 주문 상품이 없어 보낼 것을 더할 수 없습니다. 취소 내역을 확인하세요.',
} as const;

export class SendExtraNoRemainingError extends ConflictError {
  constructor() {
    super(SEND_EXTRA_NO_REMAINING.message);
  }

  getErrorCode(): string {
    return SEND_EXTRA_NO_REMAINING.code;
  }
}

export function resendLimitMessage(remaining: number): string {
  return `남은 수량(${remaining}개)보다 많이 다시 보낼 수 없습니다`;
}

export function resendLimitRefusal(remaining: number) {
  return {
    code: remaining === 0 ? 'SEND_EXTRA_SOURCE_CANCELLED' : 'SEND_EXTRA_RESEND_LIMIT',
    message: resendLimitMessage(remaining),
  } as const;
}

export class SendExtraResendLimitError extends ConflictError {
  constructor(remaining: number) {
    super(resendLimitRefusal(remaining).message);
    this.remaining = remaining;
  }

  private readonly remaining: number;

  getErrorCode(): string {
    return resendLimitRefusal(this.remaining).code;
  }
}

/** 추가 발송 자격과 재발송 상한은 고객이 처음 산 줄의 주문−취소 수량으로 판정한다. */
export async function purchasedRemainingByLine(tx: DbTx, salesOrderId: string): Promise<Map<string, number>> {
  const lines = wmsTables.salesOrderLines;
  const rows = await tx
    .select({
      id: lines.id,
      exchangeReturnLineId: lines.exchangeReturnLineId,
      extraSendReason: lines.extraSendReason,
      remaining: lineRemainingSql(lines.quantity, lines.id),
    })
    .from(lines)
    .where(eq(lines.salesOrderId, salesOrderId));

  return new Map<string, number>(
    rows.filter((line) => !isCoreAddedLine(line)).map((line): [string, number] => [line.id, line.remaining]),
  );
}

export function hasPurchasedRemaining(remainingByLine: ReadonlyMap<string, number>): boolean {
  return [...remainingByLine.values()].some((remaining) => remaining > 0);
}
