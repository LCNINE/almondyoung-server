import { filterDemoMenus } from '../demo/capabilities';
/** @format */

// src/lib/utils/menu.ts
export interface MenuItem {
  id: string;
  title: string;
  icon?: string;
  children?: MenuItem[];
  isComingSoon?: boolean;
  path?: string;
  /**
   * 미매핑 주문(채널 수집 실패 격리) 건수를 메뉴 라벨 옆에 배지로 그린다.
   * 실제 카운트 조회는 렌더 컴포넌트(sidebar-menu-item.tsx의 데스크톱 사이드바,
   * mobile-nav.tsx의 모바일 시트 내비)의 `<QuarantineMenuBadge />` 가 담당한다 —
   * 이 파일은 순수 데이터이고 훅을 가질 수 없다.
   */
  hasQuarantineBadge?: boolean;
  hasPrintOrderBadge?: boolean;
  stepRemaining?: OrderStepKey;
  step?: number;
  no?: string;
  must?: boolean;
  alsoActiveOn?: string[];
}

export type OrderStepKey =
  | 'matching'
  | 'consolidation'
  | 'waybill'
  | 'outboundBatches'
  | 'carrierCheck';

/** 단계 묶음은 `STEP 1. 제목`, 번호 항목은 `1-1. 제목`으로 그린다. */
export function menuLabel(item: MenuItem): string {
  if (item.step !== undefined) {
    return `STEP ${item.step}. ${item.title}`;
  }

  if (item.no) {
    return `${item.no}. ${item.title}`;
  }

  return item.title;
}

export interface MainMenu {
  id: string;
  title: string;
  icon: string;
  children: MenuItem[];
  defaultPath?: string; // 첫 번째 페이지 경로 추가
}

const allMenus: MainMenu[] = [
  {
    id: 'company',
    title: '회사/조직',
    icon: 'Users',
    defaultPath: '/company/attendance',
    children: [
      {
        id: 'user-management',
        title: '사용자관리',
        children: [
          // {
          //   id: 'my-account',
          //   title: '내 계정 정보',
          //   path: '/company/my-account',
          //   children: [
          //     { id: 'sub-users', title: '하부사용자 관리', isComingSoon: true },
          //     {
          //       id: 'attendance',
          //       title: '내 출퇴근',
          //       path: '/company/attendance/records',
          //     },
          //   ],
          // },
          {
            id: 'admin-accounts',
            title: '관리자·권한',
            path: '/users',
          },
          {
            id: 'iam-audit-log',
            title: '권한 변경 이력',
            path: '/users/audit-log',
          },
          {
            id: 'iam-pii-access-log',
            title: '개인정보 접속기록',
            path: '/users/pii-access-log',
          },
        ],
      },
      {
        id: 'management-support',
        title: '경영지원',
        children: [
          { id: 'operation-docs', title: '운영문서', isComingSoon: true },
          { id: 'resolutions', title: '결의서', isComingSoon: true },
          {
            id: 'staff-attendance',
            title: '직원 근무 현황',
            path: '/company/attendance',
          },
          {
            id: 'leave-attendance',
            title: '공유 휴가 캘린더',
            path: '/company/attendance/calendar',
          },
          {
            id: 'wage-settlement',
            title: '급여 정산',
            path: '/company/attendance/wage',
          },
        ],
      },
      {
        id: 'environment-settings',
        title: '환경설정',
        children: [
          {
            id: 'menu-customize',
            title: '메뉴 커스터마이즈',
            isComingSoon: true,
          },
          {
            id: 'integration',
            title: 'OAuth 클라이언트',
            path: '/company/integrations/oauth-clients',
          },
        ],
      },
    ],
  },
  {
    id: 'account-management',
    title: '채널/고객 관리',
    icon: 'Building2',
    defaultPath: '/account/customer', // 첫 번째 페이지
    children: [
      {
        id: 'customer',
        title: '고객 관리',
        children: [
          {
            id: 'customer-list',
            title: '고객 조회',
            path: '/account/customer',
          },
          { id: 'customer-purchases', title: '고객 구매 현황', path: '/account/customer-purchases' },
          { id: 'blacklist', title: '블랙리스트', path: '/account/blacklist' },
        ],
      },
      {
        id: 'sales-channel',
        title: '판매처 관리(채널정보)',
        path: '/account/sales-channel',
        children: [
          {
            id: 'medusa-customers',
            title: '메두사 고객',
            path: '/account/sales-channel/medusa-customers',
          },
        ],
      },
    ],
  },
  {
    id: 'order-shipment',
    title: '주문/출고관리',
    icon: 'Package',
    defaultPath: '/order/history', // 첫 번째 페이지
    children: [
      // 임시: WMS 출고가 시작되면 지운다(셀메이트 송장 업로드)
      {
        id: 'order-waybill-upload',
        title: '송장번호 업로드',
        path: '/order/waybill-upload',
      },
      {
        id: 'order-history',
        title: '주문내역 목록',
        path: '/order/history',
      },
      {
        id: 'step-1',
        title: '주문접수 단계',
        step: 1,
        children: [
          {
            id: 'order-input',
            title: '주문입력',
            no: '1-1',
            path: '/order/input',
          },
          {
            id: 'matching',
            title: '자동매칭',
            no: '1-2',
            path: '/order/matching',
            stepRemaining: 'matching',
          },
          {
            id: 'consolidation',
            title: '묶음정리',
            no: '1-3',
            path: '/order/consolidation',
            stepRemaining: 'consolidation',
          },
        ],
      },
      {
        id: 'step-2',
        title: '추가 확인 단계',
        step: 2,
        children: [
          {
            id: 'delivery-messages',
            title: '배송메시지 확인',
            no: '2-1',
            path: '/order/delivery-messages',
          },
        ],
      },
      {
        id: 'step-3',
        title: '송장생성 단계',
        step: 3,
        children: [
          {
            id: 'waybill-issue',
            title: '송장 출력',
            no: '3-1',
            path: '/order/waybill-issue',
            stepRemaining: 'waybill',
          },
        ],
      },
      {
        id: 'step-4',
        title: '상품발송 단계',
        step: 4,
        children: [
          {
            id: 'outbound-batches',
            title: '출고 진행',
            no: '4-1',
            path: '/order/outbound-batches',
            stepRemaining: 'outboundBatches',
          },
          {
            id: 'delivery-check',
            title: '발송 확인',
            no: '4-2',
            path: '/order/stall-board?stage=track',
            stepRemaining: 'carrierCheck',
            must: true,
          },
        ],
      },
      {
        id: 'order-lookup',
        title: '조회',
        children: [
          {
            id: 'fulfillments',
            title: '상자 찾기',
            path: '/order/fulfillments',
          },
          {
            id: 'stall-board',
            title: '정체 보드',
            path: '/order/stall-board',
          },
          {
            id: 'consignment-waybills',
            title: '위탁 송장 조회',
            path: '/order/consignment-waybills',
          },
          {
            id: 'print-orders',
            title: '와우프레스 발주',
            path: '/order/print-orders',
            hasPrintOrderBadge: true,
          },
          {
            id: 'event-failures',
            title: '이벤트 실패',
            path: '/events/failures',
          },
        ],
      },
    ],
  },
  {
    id: 'product-management',
    title: '상품관리',
    icon: 'ShoppingBag',
    defaultPath: '/mall/products-list',
    children: [
      {
        id: 'product-items',
        title: '상품',
        children: [
          {
            id: 'product-list',
            title: '상품 목록',
            path: '/mall/products-list',
          },
          {
            id: 'product-registration',
            title: '상품 등록',
            path: '/mall/product-registration',
          },
          {
            id: 'product-drafts',
            title: '작성중인 상품',
            path: '/mall/my-drafts',
          },
          {
            id: 'product-bulk-sessions',
            title: '엑셀 일괄 등록/수정',
            path: '/mall/bulk-sessions',
          },
          { id: 'product-bulk', title: '일괄 작업', path: '/mall/bulk' },
        ],
      },
      {
        id: 'product-taxonomy',
        title: '분류·태그',
        children: [
          {
            id: 'product-category',
            title: '분류/카테고리',
            path: '/mall/categories',
          },
          { id: 'product-tags', title: '태그', path: '/mall/tags' },
        ],
      },
      {
        id: 'product-channel',
        title: '채널 노출',
        children: [
          {
            id: 'channel-listings',
            title: '채널 노출 관리',
            path: '/mall/channel-listings',
            hasQuarantineBadge: true,
          },
          {
            id: 'channel-categories',
            title: '채널 카테고리',
            path: '/mall/channel-categories',
          },
        ],
      },
      {
        id: 'product-digital',
        title: '디지털 상품',
        children: [
          {
            id: 'digital-assets',
            title: '디지털 자산',
            path: '/mall/digital-assets',
          },
          {
            id: 'digital-ownerships',
            title: '디지털 사용권',
            path: '/mall/ownerships',
          },
        ],
      },
      {
        id: 'product-records',
        title: '기록·휴지통',
        children: [
          { id: 'product-audit', title: '감사 이력', path: '/mall/audit' },
          { id: 'deleted-products', title: '휴지통', isComingSoon: true },
        ],
      },
    ],
  },
  {
    id: 'inventory-product',
    title: '재고관리',
    icon: 'Boxes',
    defaultPath: '/inventory/status', // 첫 번째 페이지
    children: [
      {
        id: 'inventory-sku',
        title: '재고 상품 관리',
        children: [
          {
            id: 'inventory-status',
            title: '재고 현황',
            path: '/inventory/status',
          },
          {
            id: 'inventory-skus',
            title: 'SKU 마스터 관리',
            path: '/inventory/skus',
          },
          {
            id: 'inventory-sku-groups',
            title: 'SKU 그룹 관리',
            path: '/inventory/sku-groups',
          },
          {
            id: 'product-registration',
            title: '상품 등록',
            path: '/inventory/product-registration',
          },
          {
            id: 'inventory-reservations',
            title: '재고 예약',
            path: '/inventory/reservations',
          },
        ],
      },
      {
        id: 'product-inout',
        title: '상품 입출고',
        children: [
          {
            id: 'inventory-stock-events',
            title: '입출고 목록',
            path: '/inventory/status/events',
          },
          {
            id: 'inventory-inbound',
            title: '입고 대기',
            path: '/inventory/inbound',
          },
          {
            id: 'inventory-device-work',
            title: '기기 확인할 일',
            path: '/inventory/device-work',
          },
        ],
      },
      {
        id: 'barcode-management',
        title: '바코드 관리',
        children: [
          { id: 'product-barcode', title: '상품 바코드', isComingSoon: true },
          { id: 'location-barcode', title: '위치 바코드', isComingSoon: true },
        ],
      },
      {
        id: 'inventory-warehouse',
        title: '창고 재고 관리',
        children: [
          {
            id: 'inventory-warehouses',
            title: '창고 관리',
            path: '/inventory/warehouses',
          },
          {
            id: 'inventory-locations',
            title: '로케이션 관리',
            path: '/inventory/locations',
          },
          {
            id: 'inventory-movement',
            title: '재고 이동',
            path: '/inventory/movement',
          },
          {
            id: 'inventory-holders',
            title: '재고 소유자 관리',
            path: '/inventory/holders',
          },
          {
            id: 'inventory-delivery-profiles',
            title: '배송 프로필',
            path: '/inventory/delivery-profiles',
          },
        ],
      },
      {
        id: 'inventory-expected',
        title: '입고예정일 관리',
        children: [
          {
            id: 'inventory-inbound-shipments',
            title: '선적 입고',
            path: '/inventory/inbound-shipments',
          },
        ],
      },
      {
        id: 'purchase-order',
        title: '공급처 발주',
        children: [
          {
            id: 'inventory-purchase-orders',
            title: '발주관리',
            path: '/inventory/purchase-orders',
          },
          {
            id: 'inventory-replenishment',
            title: '보충 제안',
            path: '/inventory/replenishment',
          },
          {
            id: 'inventory-replenishment-rules',
            title: '보충 규칙',
            path: '/inventory/replenishment/rules',
          },
          {
            id: 'inventory-suppliers',
            title: '공급처 관리',
            path: '/inventory/suppliers',
          },
          {
            id: 'inventory-supplier-categories',
            title: '공급처 분류',
            path: '/inventory/supplier-categories',
          },
        ],
      },
      {
        id: 'inventory-count',
        title: '재고 조사',
        children: [
          {
            id: 'inventory-stocktaking',
            title: '재고 실사',
            path: '/inventory/stocktaking',
          },
        ],
      },
      {
        id: 'inventory-matching',
        title: '상품 매칭',
        children: [
          {
            id: 'product-matching',
            title: '상품 매칭',
            path: '/matching/products',
          },
          {
            id: 'variant-matching',
            title: '옵션 매칭',
            path: '/matching/variants',
          },
          {
            id: 'legacy-ignored-matching',
            title: '레거시 매칭 감사',
            path: '/matching/legacy-ignored',
          },
        ],
      },
      {
        id: 'inventory-measure',
        title: '실측·3D',
        children: [
          {
            id: 'inventory-sku-field-capture',
            title: '실측 작업 현황',
            path: '/inventory/sku-field-capture',
          },
          {
            id: 'inventory-sku-3d-models',
            title: '3D 업로드 현황',
            path: '/inventory/sku-3d-models',
          },
        ],
      },
    ],
  },
  {
    id: 'customer-service',
    title: 'CS',
    icon: 'Headphones',
    defaultPath: '/cs',
    children: [
      {
        id: 'cs-order-lookup',
        title: '주문조회',
        path: '/cs',
      },
      {
        id: 'channel-talk',
        title: '실시간 채널톡',
        isComingSoon: true,
      },
      {
        id: 'cs-management',
        title: 'CS 관리',
        path: '/cs/management',
      },
      {
        id: 'return-exchange',
        title: '반품·교환 관리',
        path: '/cs/return-exchange',
      },
      {
        id: 'review-management',
        title: '리뷰 관리',
        path: '/cs/reviews',
      },
      {
        id: 'purchase-satisfaction',
        title: '구매 만족도',
        path: '/cs/purchase-satisfaction',
      },
      {
        id: 'review-reward-policy',
        title: '리뷰 보상 정책',
        path: '/cs/reviews/rewards',
      },
      {
        id: 'qna-management',
        title: 'Q&A관리',
        path: '/cs/qna',
      },
      {
        id: 'business-license-management',
        title: '사업자 인증 검토',
        path: '/cs/business-licenses',
      },
      {
        id: 'privacy-incident-reports',
        title: '유출 피해제보',
        path: '/cs/privacy-incident-reports',
      },
      {
        id: 'chatbot-settings',
        title: '챗봇 설정',
        isComingSoon: true,
      },
    ],
  },
  ...(process.env.NEXT_PUBLIC_SMS_GATE_ENABLED === 'true'
    ? [
        {
          id: 'messages',
          title: '메시지',
          icon: 'MessageSquare',
          defaultPath: '/messages/send',
          children: [
            {
              id: 'message-send',
              title: '개별 메시지 전송',
              path: '/messages/send',
            },
            {
              id: 'message-bulk',
              title: '대량 메시지 전송',
              path: '/messages/bulk',
            },
            {
              id: 'message-groups',
              title: '수신자 그룹',
              path: '/messages/groups',
            },
            {
              id: 'message-campaigns',
              title: '발송 목록',
              path: '/messages/campaigns',
            },
            { id: 'message-inbox', title: '메시지함', path: '/messages/inbox' },
            {
              id: 'message-templates',
              title: '문자 템플릿',
              path: '/messages/templates',
            },
            {
              id: 'alimtalk-send',
              title: '알림톡 보내기',
              path: '/messages/alimtalk/send',
            },
            {
              id: 'alimtalk-campaigns',
              title: '알림톡 발송 목록',
              path: '/messages/alimtalk/campaigns',
            },
            {
              id: 'alimtalk-templates',
              title: '알림톡 템플릿',
              path: '/messages/alimtalk/templates',
            },
            {
              id: 'message-devices',
              title: '발송폰 디바이스',
              path: '/messages/devices',
            },
          ],
        },
      ]
    : []),
  {
    id: 'sales-statistics',
    title: '판매/통계',
    icon: 'BarChart3',
    defaultPath: '/statistics/overview',
    children: [
      {
        id: 'sales-status',
        title: '판매 현황',
        children: [
          {
            id: 'statistics-overview',
            title: '종합 대시보드',
            path: '/statistics/overview',
          },
          {
            id: 'statistics-growth',
            title: '성장 (유입·전환·재구매·목표)',
            path: '/statistics/growth',
          },
          { id: 'by-profit', title: '이익', path: '/statistics/profit' },
          { id: 'by-inventory', title: '재고', path: '/statistics/inventory' },
          { id: 'by-product', title: '상품별', path: '/statistics/products' },
          { id: 'by-option', title: '옵션별', path: '/statistics/products' },
          { id: 'by-period', title: '기간별', path: '/statistics/sales' },
          {
            id: 'by-membership',
            title: '회원등급별',
            path: '/statistics/customers',
          },
          {
            id: 'by-keyword',
            title: '검색 키워드',
            path: '/statistics/keywords',
          },
          { id: 'by-traffic', title: '유입', path: '/statistics/traffic' },
          {
            id: 'customer-insights',
            title: '고객 분석',
            path: '/statistics/insights',
          },
          {
            id: 'customer-ledger',
            title: '고객 장부',
            path: '/statistics/ledger',
          },
          { id: 'by-review', title: '리뷰', path: '/statistics/reviews' },
          {
            id: 'statistics-settings',
            title: '경영 설정 (고정비·매출 목표)',
            path: '/statistics/settings',
          },
        ],
      },
      {
        id: 'analytics',
        title: '애널리틱스',
        children: [
          {
            id: 'customer-behavior',
            title: '고객 행동',
            path: '/statistics/behavior',
          },
          {
            id: 'conversion-rate',
            title: '전환율',
            path: '/statistics/behavior',
          },
        ],
      },
      {
        // 물류 부문 — 원천 데이터 부재로 범위 밖.
        id: 'shipping-statistics',
        title: '배송 통계',
        children: [
          { id: 'combined-shipping', title: '합배송', isComingSoon: true },
          { id: 'wrong-shipping', title: '오배송', isComingSoon: true },
          { id: 'package-size', title: '택배 사이즈', isComingSoon: true },
        ],
      },
    ],
  },
  {
    id: 'own-mall',
    title: '자사몰 관리',
    icon: 'Store',
    children: [
      {
        id: 'mall-selection',
        title: '쇼핑몰 선택',
        isComingSoon: true,
      },
      {
        id: 'marketing',
        title: '마케팅',
        children: [
          {
            id: 'messages',
            title: '메시지 관리',
            path: '/mall/marketing/messages',
          },
          {
            id: 'banner-groups',
            title: '배너 그룹',
            path: '/mall/banner-groups',
          },
          { id: 'popups', title: '팝업', path: '/mall/popups' },
          {
            id: 'top-notices',
            title: '상단 공지 띠',
            path: '/mall/top-notices',
          },
          {
            id: 'season-themes',
            title: '시즌 테마',
            path: '/mall/season-themes',
          },
          { id: 'points', title: '적립금', path: '/mall/marketing/points' },
          { id: 'coupons', title: '쿠폰', path: '/mall/marketing/coupons' },
          {
            id: 'time-sale',
            title: '타임세일',
            path: '/mall/marketing/time-sale',
          },
          { id: 'events', title: '이벤트', path: '/mall/marketing/events' },
          { id: 'shop-listings', title: '샵매매', path: '/mall/shop-listings' },
          { id: 'interior-tours', title: '인테리어', path: '/mall/interior-tours' },
          {
            id: 'almond-templates',
            title: '아몬드템플릿',
            path: '/mall/almond-templates',
          },
          {
            id: 'almond-template-categories',
            title: '아몬드템플릿 카테고리',
            path: '/mall/almond-template-categories',
          },
          { id: 'deposit', title: '예치금' },
        ],
      },
      {
        id: 'customer-operations',
        title: '고객지원/운영',
        children: [{ id: 'notices', title: '공지사항', path: '/mall/notices' }],
      },
      {
        id: 'display-management',
        title: '화면/전시 관리',
        isComingSoon: true,
      },
      {
        id: 'shipping-groups',
        title: '배송비 그룹',
        path: '/mall/shipping-groups',
      },
      {
        id: 'store-regions',
        title: '리전 설정 (통화/세금)',
        path: '/mall/regions',
      },
    ],
  },
  {
    id: 'payment-management',
    title: '결제 관리',
    icon: 'CreditCard',
    defaultPath: '/payments',
    children: [
      {
        id: 'payment-list',
        title: '결제 내역',
        path: '/payments',
      },
      {
        id: 'refund-list',
        title: '환불 내역',
        path: '/payments/refunds',
      },
      {
        id: 'refund-request-list',
        title: '환불 신청 관리',
        path: '/payments/refund-requests',
      },
      {
        id: 'cash-receipt-attention',
        title: '현금영수증 확인',
        path: '/payments/cash-receipts',
      },
      {
        id: 'bank-transfer-list',
        title: '무통장입금 확인',
        path: '/payments/bank-transfers',
      },
      {
        id: 'points-management',
        title: '적립금 관리',
        path: '/payments/points',
      },
      {
        id: 'payment-methods-management',
        title: '결제수단 관리',
        path: '/payments/methods',
      },
      {
        id: 'region-management',
        title: '리전·결제수단 관리',
        path: '/payments/regions',
      },
    ],
  },
  {
    id: 'membership',
    title: '멤버십 관리',
    icon: 'Crown',
    defaultPath: '/membership/members',
    children: [
      {
        id: 'member-management',
        title: '멤버십 회원 관리',
        children: [
          {
            id: 'member-inquiry',
            title: '회원 조회',
            path: '/membership/members',
          },
          {
            id: 'recurring-billing',
            title: '정기결제 관리',
            path: '/membership/recurring-billing',
          },
          {
            id: 'collections',
            title: '출금 실패·미납 현황',
            path: '/membership/collections',
          },
          {
            id: 'payment-history',
            title: '결제 내역 조회',
            path: '/membership/billing-history',
          },
          {
            id: 'cancellation-history',
            title: '해지 내역 조회',
            path: '/membership/cancellations',
          },
        ],
      },
      {
        id: 'benefit-management',
        title: '멤버십 혜택 관리',
        children: [
          {
            id: 'membership-plans',
            title: '멤버십 플랜',
            path: '/membership/plans',
          },
        ],
      },
    ],
  },
  {
    id: 'archive',
    title: '아카이브',
    icon: 'BookOpen',
    defaultPath: '/archive',
    // 실제 문서 목록은 /archive 화면이 자기 사이드바에 트리로 그린다.
    // 여기 항목들은 사이드바와 모바일 내비에서 쓰는 진입점이다.
    children: [{ id: 'archive-pages', title: '문서', path: '/archive' }],
  },
];

export const mainMenus: MainMenu[] =
  process.env.NEXT_PUBLIC_APP_STAGE === 'demo'
    ? [
        {
          id: 'demo',
          title: '시연 관리',
          icon: 'Package',
          defaultPath: '/demo',
          children: [
            {
              id: 'demo-console',
              title: '시연 콘솔',
              path: '/demo',
            },
          ],
        },
        ...filterDemoMenus(allMenus),
      ]
    : allMenus;

// 첫 번째 페이지를 찾는 헬퍼 함수 추가
export function getFirstPagePath(menuId: string): string | null {
  const menu = getMenuById(menuId);
  if (!menu) return null;

  // defaultPath가 있으면 사용
  if (menu.defaultPath) return menu.defaultPath;

  // 없으면 children에서 첫 번째 path 찾기
  function findFirstPath(items: MenuItem[]): string | null {
    for (const item of items) {
      if (item.path) return item.path;
      if (item.children) {
        const found = findFirstPath(item.children);
        if (found) return found;
      }
    }
    return null;
  }

  return findFirstPath(menu.children);
}

function splitAddress(address: string): { base: string; query: string } {
  const at = address.indexOf('?');

  return at === -1
    ? { base: address, query: '' }
    : { base: address.slice(0, at), query: address.slice(at + 1) };
}

// 현재 경로에 해당하는 메뉴와 아이템을 찾는 함수. 쿼리가 붙은 메뉴는 그 값이 모두 같을 때만 일치한다.
export function getActiveMenuAndItem(
  currentPath: string,
  search = ''
): {
  menuId: string | null;
  itemId: string | null;
} {
  const current = new URLSearchParams(search);

  function queryMatches(query: string): boolean {
    return [...new URLSearchParams(query)].every(
      ([key, value]) => current.get(key) === value
    );
  }

  function findExactMatch(
    items: MenuItem[],
    withQuery: boolean
  ): MenuItem | null {
    for (const item of items) {
      if (item.path) {
        const { base, query } = splitAddress(item.path);
        const sameQuery = query !== '' && queryMatches(query);
        const samePath =
          base === currentPath || item.alsoActiveOn?.includes(currentPath);

        if (samePath && (withQuery ? sameQuery : query === '')) {
          return item;
        }
      }

      if (item.children) {
        const found = findExactMatch(item.children, withQuery);
        if (found) return found;
      }
    }

    return null;
  }

  // 하위 경로 매칭을 찾는 함수 (가장 긴 경로 우선)
  function findPrefixMatch(items: MenuItem[]): MenuItem | null {
    let bestMatch: MenuItem | null = null;
    let bestMatchLength = 0;

    function walk(list: MenuItem[]) {
      for (const item of list) {
        const base = item.path ? splitAddress(item.path).base : '';

        if (base && currentPath.startsWith(base + '/')) {
          if (base.length > bestMatchLength) {
            bestMatch = item;
            bestMatchLength = base.length;
          }
        }

        if (item.children) {
          walk(item.children);
        }
      }
    }

    walk(items);

    return bestMatch;
  }

  // 1단계: 쿼리가 붙은 정확한 일치, 쿼리 없는 정확한 일치 순
  for (const withQuery of [true, false]) {
    for (const menu of mainMenus) {
      const exactMatch = findExactMatch(menu.children, withQuery);
      if (exactMatch) {
        return { menuId: menu.id, itemId: exactMatch.id };
      }
    }
  }

  // 2단계: 하위 경로 매칭 시도 (가장 긴 경로 우선)
  for (const menu of mainMenus) {
    const prefixMatch = findPrefixMatch(menu.children);
    if (prefixMatch) {
      return { menuId: menu.id, itemId: prefixMatch.id };
    }
  }

  return { menuId: null, itemId: null };
}

export function getMenuById(id: string): MainMenu | null {
  return mainMenus.find((menu) => menu.id === id) || null;
}
export function getMenuItemById(
  menuId: string,
  itemId: string
): MenuItem | null {
  const menu = getMenuById(menuId);
  if (!menu) return null;

  function findItem(items: MenuItem[]): MenuItem | null {
    for (const item of items) {
      if (item.id === itemId) return item;
      if (item.children) {
        const found = findItem(item.children);
        if (found) return found;
      }
    }
    return null;
  }

  return findItem(menu.children);
}
