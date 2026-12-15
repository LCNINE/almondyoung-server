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
  ORDER_HAS_WMS_WAYBILL: '물류센터에서 이미 송장을 낸 주문입니다',
  TRACKING_VOIDED: '무효로 정정한 송장번호입니다. 다시 쓰려면 주문내역에서 그 송장을 복구하세요',
  TRACKING_IN_WMS: '물류센터 송장으로 이미 쓰는 번호입니다. 셀메이트에서 번호를 확인해 고친 뒤 다시 올리세요',
};
