import type { RecipientForm } from '@/features/order/fulfillments/detail/recipient-revision';

/** 서버가 가려서 내린 받는 분 정보인가. 가림 모양은 libs/shared/src/pii/mask.ts */
export function isMaskedRecipient(form: RecipientForm): boolean {
  return (
    [form.recipientName, form.phone, form.postalCode].some((v) =>
      v.includes('*')
    ) ||
    form.roadAddress.trim().endsWith('…') ||
    [form.detailAddress, form.deliveryNote].includes('[가림]')
  );
}
