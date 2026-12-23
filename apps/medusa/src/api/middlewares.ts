import { authenticate, defineMiddlewares } from '@medusajs/framework/http';
import { createCartLockAwareErrorHandler } from './cart-lock-conflict';
import { validateAndTransformBody, validateAndTransformQuery } from '@medusajs/framework';
import { StorePurchaseSatisfactionWrite } from './store/orders/[id]/purchase-satisfaction/validators';
import { StoreAddLineItem } from './store/carts/[id]/add-line-item/validators';
import { adminRouteMiddlewares } from './admin/middlewares';
import { fillLegacyAuthProvider } from './auth/fill-legacy-auth-provider';
import { defaultReturnWriteMiddlewares } from './reject-default-return-writes';
import { listTransformQueryConfig as ordersListQueryConfig } from './store/orders-list/query-config';
import { StoreGetOrdersListParams } from './store/orders-list/validators';
import { perCustomerLimitMiddleware } from './store/carts/middlewares/per-customer-limit';
import { cartMembershipPriceVisibilityMiddleware } from './store/carts/middlewares/membership-price-visibility';
import { customerCreationIdentityMiddleware } from './store/customers/identity-metadata';
import { rejectAwaitingDepositCompleteMiddleware } from './store/carts/middlewares/reject-awaiting-deposit-complete';
import { requireCartCustomerMiddleware } from './store/carts/middlewares/require-cart-customer';
import { membershipPriceVisibilityMiddleware } from './store/products/middlewares/membership-price-visibility';
import { storeFieldSelectionMiddleware } from './store/field-selection';
import {
  promotionAdditionalDataCreateShape,
  promotionAdditionalDataUpdateShape,
} from './admin/promotions/additional-data-schema';

// 멤버십가 표시 정책: 비회원 응답에서 멤버십가 metadata만 제거한다 (상품 숨김 아님).
// authenticate(allowUnauthenticated)로 로그인 고객의 auth_context를 채운 뒤 멤버 여부를 판별한다.
const membershipPriceVisibilityMiddlewares = [
  authenticate('customer', ['session', 'bearer'], { allowUnauthenticated: true }),
  membershipPriceVisibilityMiddleware,
];

// 프로파일링용 타이밍 미들웨어
const timingMiddleware = (req: any, res: any, next: any) => {
  const start = Date.now();
  const path = req.originalUrl || req.url;
  const method = req.method;

  res.on('finish', () => {
    const duration = Date.now() - start;
    // 300ms 이상 걸리는 요청만 로깅 (눈에 띄게 느린 요청)
    if (duration > 300) {
      console.log(`[SLOW] ${method} ${path} - ${duration}ms (status: ${res.statusCode})`);
    }
  });

  next();
};

export default defineMiddlewares({
  // 카트 락 경합을 500 unknown 대신 409 로 내보낸다. 나머지 에러 처리는 기본 핸들러 그대로.
  errorHandler: createCartLockAwareErrorHandler(),
  routes: [
    // 모든 요청에 타이밍 미들웨어 적용
    {
      matcher: '/*',
      middlewares: [timingMiddleware],
    },
    // method 를 적지 않는다 — 적으면 코어의 쿼리 검증보다 늦게 돌아 효과가 없다.
    {
      matcher: '/store/*',
      middlewares: [storeFieldSelectionMiddleware],
    },
    // 서버 간 호출(channel-adapter). 다른 Medusa 호출과 같은 시크릿 API 키로 들어온다.
    {
      matcher: '/hooks/payment-events',
      middlewares: [authenticate('user', ['api-key'])],
    },
    // method 를 적어야 코어의 authenticate 가 auth_context 를 채운 뒤에 돈다.
    {
      matcher: '/auth/token/refresh',
      method: 'POST',
      middlewares: [fillLegacyAuthProvider],
    },
    ...adminRouteMiddlewares,
    // 기본 반품·교환·클레임·사유 쓰기 라우트 차단(K8). 우리 반품 라우트는 다른 경로에 둔다.
    ...defaultReturnWriteMiddlewares,
    // additional_data 안쪽 검증 (#488 N7). 코어 zod 는 여기를 z.record(z.unknown()) 로 열어두므로
    // 어휘 밖 값이 워크플로까지 갔다가 DB CHECK 에서 500 이 났고, 그 시점엔 프로모션이 이미
    // active 로 만들어져 있었다. 검증기를 걸면 400 이고 프로모션 행이 남지 않는다(실측).
    // 쓰기 핸들러는 코어 것이지만 이 검증기는 그대로 걸린다 — 코어 validator 가
    // req.additionalDataValidator 를 읽어 스키마에 합쳐 넣기 때문이다(WithAdditionalData).
    {
      matcher: '/admin/promotions',
      method: 'POST',
      additionalDataValidator: promotionAdditionalDataCreateShape,
    },
    {
      matcher: '/admin/promotions/:id',
      method: 'POST',
      additionalDataValidator: promotionAdditionalDataUpdateShape,
    },
    {
      matcher: '/store/products',
      method: 'GET',
      middlewares: membershipPriceVisibilityMiddlewares,
    },
    {
      matcher: '/store/products/:id',
      method: 'GET',
      middlewares: membershipPriceVisibilityMiddlewares,
    },
    {
      matcher: '/store/products-sorted',
      method: 'GET',
      middlewares: membershipPriceVisibilityMiddlewares,
    },
    // Global matcher covers create, retrieve, edits and nested cart routes before their handlers.
    // The customer's saved cart has a separate route and returns the same cart payload.
    {
      matcher: '/store/carts',
      middlewares: [
        authenticate('customer', ['session', 'bearer'], { allowUnauthenticated: true }),
        cartMembershipPriceVisibilityMiddleware,
      ],
    },
    {
      matcher: '/store/customers/me/cart',
      middlewares: [
        authenticate('customer', ['session', 'bearer'], { allowUnauthenticated: true }),
        cartMembershipPriceVisibilityMiddleware,
      ],
    },
    {
      // 회원 여부로 회원 전용 노출 상품을 목록·개수에서 뺀다. 응답에 상품 본문이 없어 가격 은닉 미들웨어는 필요 없다.
      matcher: '/store/membership-hall',
      method: 'GET',
      middlewares: [authenticate('customer', ['session', 'bearer'], { allowUnauthenticated: true })],
    },
    // assigned_only/claimable 게이트는 promo_codes 를 받는 모든 카트 경로에 걸어야 한다.
    // 기본 Medusa 의 POST /store/carts(create) 와 POST /store/carts/:id(update) 도
    // body.promo_codes 를 updateCartPromotionsWorkflow 로 적용하므로, /promotions 만
    // 막으면 카트 생성/수정 시점에 미할당 쿠폰을 붙여 게이트를 우회할 수 있다.
    // 가입 때 신원 키(almond_user_id 등)를 본문이 아니라 로그인 신원에서 채운다
    {
      matcher: '/store/customers',
      method: 'POST',
      middlewares: [
        authenticate('customer', ['session', 'bearer'], { allowUnregistered: true }),
        customerCreationIdentityMiddleware,
      ],
    },
    {
      matcher: '/store/carts',
      method: 'POST',
      middlewares: [
        authenticate('customer', ['session', 'bearer'], { allowUnauthenticated: true }),
        perCustomerLimitMiddleware,
      ],
    },
    {
      matcher: '/store/carts/:id',
      method: 'POST',
      middlewares: [
        authenticate('customer', ['session', 'bearer'], { allowUnauthenticated: true }),
        perCustomerLimitMiddleware,
      ],
    },
    {
      matcher: '/store/carts/:id/add-line-item',
      method: 'POST',
      middlewares: [validateAndTransformBody(StoreAddLineItem)],
    },
    {
      matcher: '/store/carts/:id/promotions',
      method: 'POST',
      middlewares: [
        authenticate('customer', ['session', 'bearer'], { allowUnauthenticated: true }),
        perCustomerLimitMiddleware,
      ],
    },
    {
      // 무통장 입금대기 intent 의 cart 를 HTTP 로 complete 하는 경로를 막는다(미입금 출고 방지).
      // 정상 무통장 주문은 wallet 웹훅이 in-process 로 선생성하므로 이 라우트를 거치지 않는다.
      matcher: '/store/carts/:id/complete',
      method: 'POST',
      middlewares: [rejectAwaitingDepositCompleteMiddleware],
    },
    {
      matcher: '/store/payment-collections/:id/payment-sessions',
      method: 'POST',
      middlewares: [requireCartCustomerMiddleware],
    },
    {
      matcher: '/store/coupons/preview',
      method: 'GET',
      middlewares: [authenticate('customer', ['session', 'bearer'], { allowUnauthenticated: true })],
    },
    {
      matcher: '/store/events/:slug',
      method: 'GET',
      middlewares: [authenticate('customer', ['session', 'bearer'], { allowUnauthenticated: true })],
    },
    {
      matcher: '/store/customers/me/promotions',
      middlewares: [authenticate('customer', ['session', 'bearer'])],
    },
    {
      matcher: '/store/customers/me/promotions/:id/claim',
      method: 'POST',
      middlewares: [authenticate('customer', ['session', 'bearer'])],
    },
    {
      matcher: '/store/customers/me/cart',
      middlewares: [authenticate('customer', ['session', 'bearer'])],
    },
    {
      matcher: '/store/customers/me/refresh-cart-prices',
      middlewares: [authenticate('customer', ['session', 'bearer'])],
    },
    {
      matcher: '/store/orders/:id/confirm-purchase',
      middlewares: [authenticate('customer', ['session', 'bearer'])],
    },
    {
      // method 없이 — 하위 /:return_id/cancel 까지 덮는다. 반품은 로그인 고객의 본인 주문만(소유 확인은 워크플로)
      matcher: '/store/orders/:id/returns',
      middlewares: [authenticate('customer', ['session', 'bearer'])],
    },
    {
      matcher: '/store/orders/:id/purchase-satisfaction',
      middlewares: [authenticate('customer', ['session', 'bearer'])],
    },
    {
      method: ['PUT'],
      matcher: '/store/orders/:id/purchase-satisfaction',
      middlewares: [validateAndTransformBody(StorePurchaseSatisfactionWrite)],
    },
    {
      matcher: '/store/orders/:id/returnable',
      middlewares: [authenticate('customer', ['session', 'bearer'])],
    },
    {
      // 커스텀 주문 목록(기간 필터 지원) — 본인 주문만 조회 가능하도록 인증 필수.
      // validateAndTransformQuery(확장 validator)로 created_at 을 허용하고 fields 를 정규화한다.
      matcher: '/store/orders-list',
      method: 'GET',
      middlewares: [
        authenticate('customer', ['session', 'bearer']),
        validateAndTransformQuery(StoreGetOrdersListParams, ordersListQueryConfig),
      ],
    },
  ],
});
