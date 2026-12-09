export type CashReceiptNumberUpdate = { cashReceiptNumber?: string | null };

/** undefined 는 그대로 두고, 빈 값·null 은 지우고, 값은 저장한다. */
export function cashReceiptNumberUpdate(input: string | null | undefined): CashReceiptNumberUpdate {
  if (input === undefined) return {};

  return { cashReceiptNumber: input || null };
}
