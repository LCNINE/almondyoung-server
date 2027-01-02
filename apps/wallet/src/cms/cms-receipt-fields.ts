export type CashReceiptNumberUpdate = { cashReceiptNumber?: string | null };

export function cashReceiptNumberUpdate(input: string | null | undefined): CashReceiptNumberUpdate {
  if (input === undefined) return {};

  return { cashReceiptNumber: input || null };
}
