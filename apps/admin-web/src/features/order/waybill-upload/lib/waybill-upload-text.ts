// 임시: WMS 출고가 시작되면 지운다(셀메이트 송장 업로드)
import type {
  SellmateWaybillErrorCode,
  SellmateWaybillVerdict,
} from '@/lib/api/domains/orders/sellmate-waybills.client';

export const VERDICT_LABEL: Record<SellmateWaybillVerdict, string> = {
  attach: '붙임',
  unchanged: '변경 없음',
  error: '오류',
};

export const ERROR_TEXT: Record<SellmateWaybillErrorCode, string> = {
  ORDER_NO_UNREADABLE: '주문번호를 읽을 수 없습니다',
  ORDER_NOT_FOUND: '우리 주문에서 찾을 수 없습니다',
  ORDER_CANCELLED: '취소된 주문입니다',
  TRACKING_MISSING: '송장번호가 없습니다',
  CARRIER_UNKNOWN: '모르는 택배사입니다',
  TRACKING_TAKEN: '다른 주문에 이미 붙은 송장번호입니다',
  TRACKING_IN_WMS: '우리 창고 출고 송장 번호입니다 — 출고 화면에서 확인하세요',
};
