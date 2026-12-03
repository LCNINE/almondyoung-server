import { SQL, sql } from 'drizzle-orm';

/** 보낼 것 더하기(CS 허브 PR2c)의 사유. missing·damaged 는 재발송, sample·service 는 덤이다 */
export const EXTRA_SEND_REASONS = ['missing', 'damaged', 'sample', 'service'] as const;
export type ExtraSendReason = (typeof EXTRA_SEND_REASONS)[number];
/** 원래 줄을 다시 보내는 사유 — resend_of_line_id 가 있어야 한다 */
export const RESEND_REASONS: readonly ExtraSendReason[] = ['missing', 'damaged'];

export interface CoreAddedLineMarks {
  exchangeReturnLineId: string | null;
  extraSendReason: string | null;
}

/**
 * 채널이 아닌 core 가 더한 줄 — 교환 대체 줄 또는 보낼 것 더하기 줄.
 * 채널 품목 번호가 없고 채널 대조·발송 이벤트 줄에서 빠진다.
 */
export function isCoreAddedLine(line: CoreAddedLineMarks): boolean {
  // 칸을 고르지 않은 행이면(undefined) «채널 줄»로 새지 않고 결함으로 멈춘다 — 타입이 막고, 런타임도 막는다
  if (line.exchangeReturnLineId === undefined || line.extraSendReason === undefined) {
    throw new Error('sales order line was read without core-added marks');
  }
  return line.exchangeReturnLineId !== null || line.extraSendReason !== null;
}

/** 같은 판정을 SQL 로 — `line` 은 sales_order_lines 별칭(예: sql`exchange_line`) */
export function coreAddedLineSql(line: SQL): SQL {
  return sql`(${line}.exchange_return_line_id IS NOT NULL OR ${line}.extra_send_reason IS NOT NULL)`;
}
