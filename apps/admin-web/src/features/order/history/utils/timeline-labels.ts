export const RELATION_LABELS: Record<
  string,
  { label: string; color: string; icon: string }
> = {
  // 취소
  opened_cancellation: {
    label: '주문 취소 처리됨',
    color: 'bg-red-100 text-red-700',
    icon: '✕',
  },
  cancellation_cancelled_fulfillment_order: {
    label: '출고주문 취소됨',
    color: 'bg-orange-100 text-orange-700',
    icon: '📦',
  },
  cancellation_closed_fulfillment_creation_backlog: {
    label: '출고 대기 닫힘',
    color: 'bg-gray-100 text-gray-600',
    icon: '⏹',
  },
  cancellation_revoked_digital_ownership: {
    label: '디지털 권리 회수됨',
    color: 'bg-purple-100 text-purple-700',
    icon: '🔒',
  },
  cancellation_linked_wallet_refund: {
    label: '환불 연결됨',
    color: 'bg-blue-100 text-blue-700',
    icon: '💳',
  },
  cancellation_preserved_shipped_fulfillment_order_item: {
    label: '출고 항목 보존 (반품 필요)',
    color: 'bg-yellow-100 text-yellow-700',
    icon: '⚠️',
  },
  cancellation_post_shipment_handoff: {
    label: '출고 후 처리 이관',
    color: 'bg-yellow-100 text-yellow-700',
    icon: '🔄',
  },
  // CS
  opened_cs_case: {
    label: 'CS 케이스 생성됨',
    color: 'bg-indigo-100 text-indigo-700',
    icon: '📋',
  },
  // 정정
  opened_amendment: {
    label: '주문 정정됨',
    color: 'bg-cyan-100 text-cyan-700',
    icon: '✏️',
  },
};

export const ENTITY_TYPE_LABELS: Record<string, string> = {
  sales_order: '판매주문',
  order_cancellation: '주문취소',
  fulfillment_order: '출고주문',
  fulfillment_order_creation_backlog: '출고 대기',
  digital_asset_ownership: '디지털 자산',
  wallet_refund: '환불',
  wallet_payment_intent: '결제 인텐트',
  wallet_charge: '결제',
  cs_case: 'CS 케이스',
  sales_order_amendment: '주문 정정',
  return_handoff: '반품 이관',
  recovery_handoff: '회수 이관',
};

export const EFFECT_STATUS_LABELS: Record<string, string> = {
  PENDING: '처리 중',
  SUCCEEDED: '완료',
  FAILED: '실패',
  MANUAL_PENDING: '수동 처리 대기',
  pending: '처리 중',
  succeeded: '완료',
  failed: '실패',
  manual_pending: '수동 처리 대기',
  requested: '접수됨',
  approved: '승인됨',
  rejected: '거절됨',
  collection_pending: '수거 대기',
  collected: '수거 완료',
  inspected: '검수 완료',
  completed: '완료',
};
