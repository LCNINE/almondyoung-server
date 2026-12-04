import { isValidBusinessRegistrationNumber } from './payer-number';

export interface CashReceiptChoice {
  holderType: 'personal' | 'business';
  phone: string;
  payerNumber: string;
  cashReceipt: boolean;
  /** 다른 번호로 받기에 넣은 값. 빈 값이면 기본 번호 */
  cashReceiptNumber: string;
}

const MOBILE_PATTERN = /^01[016789]\d{7,8}$/;

export function defaultCashReceiptNumber(choice: CashReceiptChoice): string {
  return choice.holderType === 'business' ? choice.payerNumber : choice.phone;
}

/** 효성에 보낼 현금영수증 번호. 끄면 빈 값이다. */
export function resolveCashReceiptNumber(choice: CashReceiptChoice): string {
  if (!choice.cashReceipt) return '';

  const custom = choice.cashReceiptNumber.replace(/\D/g, '');

  return custom || defaultCashReceiptNumber(choice);
}

export function isValidCashReceiptNumber(digits: string): boolean {
  return MOBILE_PATTERN.test(digits) || isValidBusinessRegistrationNumber(digits);
}
