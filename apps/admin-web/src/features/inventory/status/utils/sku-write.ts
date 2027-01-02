import { getServerDenyMessage, parseServerError } from '@/lib/api/server-error';
import { UNKNOWN_RESULT_MESSAGE } from '@/lib/api/transport-message';
import { StockError, stockErrorText } from './stock-write';

export const BARCODE_MAX = 64;
export const SKU_NAME_MAX = 255;

export const noAnswer = (err: unknown) =>
  !(err instanceof StockError) &&
  (parseServerError(err).status === null ||
    getServerDenyMessage(err) === UNKNOWN_RESULT_MESSAGE);

export function skuErrorText(err: unknown): string {
  if (noAnswer(err)) {
    return '응답을 받지 못해 바뀌었는지 알 수 없어요. 창을 다시 열어 확인해 주세요';
  }

  const { status, code } = parseServerError(err);

  if (code === 'SKU_DELIVERY_PROFILE_REQUIRED') {
    return '배송 프로필이 없어요. SKU 마스터 관리에서 먼저 골라 주세요';
  }
  if (status === 404) return '지워진 옵션이에요. 목록을 새로 불러와 주세요';

  return stockErrorText(err);
}

export function addBarcodeErrorText(err: unknown, barcode: string): string {
  if (noAnswer(err)) {
    return `응답을 받지 못했어요. ${barcode} 바코드가 목록에 있는지 확인해 주세요`;
  }

  const { status, message } = parseServerError(err);

  if (status === 409) {
    return /^Barcode .* already exists/.test(message)
      ? '이미 등록된 바코드예요'
      : message;
  }

  return skuErrorText(err);
}

export function removeBarcodeErrorText(err: unknown, barcode: string): string {
  if (noAnswer(err)) {
    return `응답을 받지 못했어요. ${barcode} 바코드가 목록에서 지워졌는지 확인해 주세요`;
  }

  const { status, message } = parseServerError(err);

  if (status === 400 && message.includes('primary')) {
    return '대표 바코드는 지울 수 없어요';
  }
  if (status === 404 && message.startsWith('Barcode')) {
    return '이미 지워진 바코드예요';
  }

  return skuErrorText(err);
}
