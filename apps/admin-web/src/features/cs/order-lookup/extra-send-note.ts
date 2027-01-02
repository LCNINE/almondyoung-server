import type { CsRecord } from '@/lib/api/domains/orders/order-work-view.client';

/** 작업 목록에는 서버가 만든 더 보내기 문구만 보인다. 자유 글과 송장 번호는 표시하지 않는다. */
export function extraSendNote(record: CsRecord): string | null {
  if (record.type !== 'order_edit' || !record.key.startsWith('extra-send:')) {
    return null;
  }

  const note = record.note ?? null;
  if (
    !note ||
    !/^(누락 재발송|파손 재발송|샘플 더 보내기|서비스 더 보내기) [1-9]\d*개$/.test(
      note
    )
  ) {
    return null;
  }

  return note;
}
