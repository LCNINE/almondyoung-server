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

/** 끄면 빈 값을 보낸다. */
export function resolveCashReceiptNumber(choice: CashReceiptChoice): string {
  if (!choice.cashReceipt) return '';

  const custom = choice.cashReceiptNumber.replace(/\D/g, '');

  return custom || defaultCashReceiptNumber(choice);
}

export function appendCashReceiptNumber(formData: FormData, choice: CashReceiptChoice, touched = true): void {
  if (!touched) return;

  formData.append('cashReceiptNumber', resolveCashReceiptNumber(choice));
}

export function isValidCashReceiptNumber(digits: string): boolean {
  return MOBILE_PATTERN.test(digits) || isValidBusinessRegistrationNumber(digits);
}

/** 다른 번호 칸의 오류 문구. 타이핑 중에는 띄우지 않고, 칸을 벗어났거나 11자리를 넘으면 본다. */
export function cashReceiptNumberError(digits: string, touched: boolean): string | null {
  if (!digits || isValidCashReceiptNumber(digits)) return null;

  if (!touched && digits.length < 11) return null;

  return '휴대폰 번호나 사업자등록번호 10자리를 넣어주세요.';
}
