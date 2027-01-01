import { MedusaError, Modules } from '@medusajs/framework/utils';
import { completeCartWorkflow } from '@medusajs/medusa/core-flows';
import { ContainerRegistrationKeys } from '@medusajs/framework/utils';
import { ICartModuleService } from '@medusajs/framework/types';
import { PROMOTION_META_MODULE } from '../../../modules/promotion-meta';
import {
  CUSTOMS_CODE_MESSAGE,
  MEMBERS_ONLY_MESSAGE,
  WELCOME_LIMIT_MESSAGE,
} from '../../../modules/almond-payment/order-rejection';
import PromotionMetaModuleService from '../../../modules/promotion-meta/service';
import { requiresIssuance, resolveVisibility } from '../../../api/admin/promotions/helpers';
import { isUsable, hasPolicyStarted } from '../../../modules/promotion-meta/validity';
import { StepResponse } from '@medusajs/framework/workflows-sdk';
import { grantsFor, grantsGovernUsage } from '../../../modules/promotion-meta/grants';
import { consumeCouponGrantsForCart, type ConsumeRequest } from './consume-coupon-grants';
import type { CouponGrantRow } from '../../../modules/promotion-meta/service';
import { findPromotionCapViolations } from './enforce-promotion-cap';
import { assertNoStackedShippingAdjustments } from './shipping-discount-stacking';
import {
  reservePurchaseLimitsForCart,
  restoreCompleteCartCompensation,
  restorePurchaseLimitClaims,
  type CompleteCartCompensation,
} from './purchase-limit';
import { isOverseasProduct, requiresMembershipToPurchase, type MembershipProduct } from '../../../utils/membership-filter';
// import { getInventoryValidationFailures } from '../../../utils/validate-inventory';

const PERSONAL_CUSTOMS_CODE_PATTERN = /^[A-Za-z]\d{12}$/;
const WELCOME_MEMBERSHIP_TAG = 'welcome-membership';

completeCartWorkflow.hooks.validate(async ({ cart }, { container, runId }) => {
  const query = container.resolve(ContainerRegistrationKeys.QUERY);

  // 훅 입력 카트의 정본은 `customer.*` 다(`completeCartFields` 엔 최상위 `customer_id` 가 없다 —
  // ADR-0034 측정 4). 워크플로 자신도 `cart.customer?.id` 로 읽는다.
  const customerId: string | null = cart.customer?.id ?? cart.customer_id ?? null;
  const promotionMetaService = container.resolve<PromotionMetaModuleService>(PROMOTION_META_MODULE);
  // 소모는 훅의 «마지막» 이다(ADR-0034 결정 5). 앞에서는 판정만 모은다.
  const consumeRequests: ConsumeRequest[] = [];

  // 쿠폰 정책 재검증 — cart-add 이후 주문 완료 사이 race window 차단
  // promotions relation은 validate hook 인자에 보장되지 않으므로 cart.id로 명시 재조회
  const { data: cartsWithPromos } = await query.graph({
    entity: 'cart',
    fields: ['id', 'promotions.id'],
    filters: { id: cart.id },
  });
  const cartPromos: Array<{ id: string }> = (cartsWithPromos?.[0] as any)?.promotions ?? [];

  if (cartPromos.length) {
    // 발급된 «한 장»들을 한 번에 가져온다 — 카트에 붙은 프로모션마다 조회하지 않는다.
    // 여기서 읽는 것은 «발급받았는가»(requiresIssuance) 와 «장이 사용을 지배하는가» 뿐이다.
    // «쓸 장이 있는가» 는 읽지 않는다 — 훅 끝의 소모가 그 검사다(읽고 검사한 뒤 쓰지 않는다, 결정 1).
    const grants: CouponGrantRow[] = customerId ? await promotionMetaService.listGrantsForCustomer(customerId) : [];

    for (const promo of cartPromos) {
      const meta = await promotionMetaService.getByPromotionId(promo.id);

      const mine = grantsFor(grants, promo.id);
      const now = new Date();

      // 🔴 정책 시작(`starts_at`)은 **장 유무 분기 밖**이다 — 장을 가진 고객에게만 `starts_at` 이
      // 사라지면 안 된다. 사유가 다르므로 토큰도 다르다(`COUPON_NOT_STARTED`) — 카트 미들웨어·preview
      // 와 같은 토큰이라 세 표면의 라벨이 일치한다.
      if (!hasPolicyStarted(meta, now)) {
        throw new MedusaError(MedusaError.Types.INVALID_DATA, 'COUPON_NOT_STARTED');
      }

      // 🔴 `public` 쿠폰은 장이 있어도 정책이 정한다 (#488 A2) — 카트 미들웨어와 «같은» 판정이어야
      // 한다. 장이 지배하면 만료·소모 판정은 훅 끝의 소모(`none` → COUPON_EXPIRED)가 한다.
      const grantsGovern = grantsGovernUsage(mine, resolveVisibility(meta));
      if (!grantsGovern && !isUsable(null, meta, now)) {
        throw new MedusaError(MedusaError.Types.INVALID_DATA, 'COUPON_EXPIRED');
      }

      // 메타가 없으면 «발급 필요» 다(닫힌 기본값 — #488 N7). 옛 코드는 undefined 라 백스톱도 통과했다.
      if (requiresIssuance(meta)) {
        if (!customerId || mine.length === 0) {
          throw new MedusaError(MedusaError.Types.INVALID_DATA, '이 쿠폰은 발급된 고객만 사용할 수 있습니다.');
        }
        // 발급은 받았는데 쓸 장이 없는 경우는 훅 끝의 소모가 거른다.
      }

      consumeRequests.push({ promotion_id: promo.id, grants_govern: grantsGovern });
    }
  }

  // 정률 쿠폰 최대 할인금액 백스톱 (#488 A4 / P10-B).
  //
  // 정상 경로(카트 생성·수정·프로모션 라우트)는 전부 캡을 걸고 지나간다. 여기가 켜진다는 것은
  // Medusa 업그레이드가 재계산 경로를 옮겼거나 누군가 adjustment 를 직접 건드렸다는 뜻이다.
  //
  // ⚠️ **여기서 고치지 않는다.** 이 시점엔 결제 컬렉션 금액이 이미 잡혀 있어, 할인을 줄이면
  // 주문 총액이 올라가 승인된 결제액과 어긋난다("덜 받고 출고"). 막는 쪽이 옳다 —
  // 최악이 "이 경로로는 쿠폰이 안 먹는다"가 되고 "돈이 나갔다"가 되지 않는다.
  const capViolations = await findPromotionCapViolations(container, cart.id);
  if (capViolations.length) {
    throw new MedusaError(
      MedusaError.Types.INVALID_DATA,
      '쿠폰 할인 한도가 초과되었습니다. 장바구니를 새로고침한 뒤 다시 시도해주세요.',
    );
  }

  // 한 배송 방법에 할인이 둘이면 주문으로 바꾸는 단계가 DB 인덱스에 걸린다 — 사유를 주고 여기서 멈춘다 (#1215).
  await assertNoStackedShippingAdjustments(container, cart.id);

  // cart.email이 없고 customer_id가 있으면 customer.email로 자동 채우기
  if (!cart.email && customerId) {
    const { data: customers } = await query.graph({
      entity: 'customer',
      fields: ['id', 'email'],
      filters: { id: customerId },
    });

    const customer = customers?.[0];

    if (customer?.email) {
      const cartService = container.resolve<ICartModuleService>(Modules.CART);
      await cartService.updateCarts(cart.id, { email: customer.email });
      // cart 객체도 업데이트 (이후 로직에서 사용될 수 있으므로)
      cart.email = customer.email;
    }
  }

  // 해외직구 상품 통관부호 검증 — 주문 완료 직전 최종 방어
  const { data: cartsWithItems } = await query.graph({
    entity: 'cart',
    fields: [
      'id',
      'shipping_address.metadata',
      'items.variant.id',
      'items.variant.metadata',
      'items.variant.product.metadata',
      'items.variant.product.tags.value',
    ],
    filters: { id: cart.id },
  });

  const fullCart = cartsWithItems?.[0] as any;
  const cartItems: Array<{
    variant?: { product?: (MembershipProduct & { tags?: Array<{ value?: string }> }) | null } | null;
  }> = fullCart?.items ?? [];

  // 멤버십 전용 구매 상품 최종 방어 — 게이트 적용 전에 담아둔 카트, 담은 뒤 멤버십 만료를 잡는다.
  const hasMembersOnlyPurchase = cartItems.some((item) => {
    const product = item?.variant?.product;
    return product ? requiresMembershipToPurchase(product as MembershipProduct) : false;
  });

  if (hasMembersOnlyPurchase) {
    const membershipGroupId = process.env.MEDUSA_MEMBERSHIP_GROUP_ID?.trim();
    let isMember = false;

    if (customerId && membershipGroupId) {
      const { data: memberCustomers } = await query.graph({
        entity: 'customer',
        fields: ['id', 'groups.id'],
        filters: { id: customerId },
      });
      const groups: Array<{ id?: string }> = (memberCustomers?.[0] as any)?.groups ?? [];
      isMember = groups.some((group) => group?.id === membershipGroupId);
    }

    if (!isMember) {
      throw new MedusaError(MedusaError.Types.NOT_ALLOWED, MEMBERS_ONLY_MESSAGE);
    }
  }

  const hasOverseasProduct = cartItems.some((item) => {
    const product = item?.variant?.product;
    return product ? isOverseasProduct(product as MembershipProduct) : false;
  });

  if (hasOverseasProduct) {
    const personalCustomsCode = (fullCart?.shipping_address?.metadata as Record<string, unknown> | null)
      ?.personalCustomsCode;
    const code = typeof personalCustomsCode === 'string' ? personalCustomsCode.trim() : '';

    if (!code) {
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        CUSTOMS_CODE_MESSAGE,
      );
    }

    if (!PERSONAL_CUSTOMS_CODE_PATTERN.test(code)) {
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        CUSTOMS_CODE_MESSAGE,
      );
    }
  }

  // ── 웰컴 멤버십: 유저당 평생 1개 (진행 중 주문 포함) 최종 방어 ──
  // addToCart hook 은 "장바구니당 1개"만 막는다. 무통장입금처럼 결제확정(capture) 전에는
  // has_purchased 가 아직 false 라, 장바구니를 새로 만들어 주문을 반복하면 add 단계
  // 자격검증을 통과해버린다. 주문 생성 직전에 "이미 취소되지 않은 웰컴 주문이 있는가"를
  // 직접 확인해 그 갭을 닫는다. 취소/만료 주문은 canceled_at 로 자동 제외되어 재구매가
  // 가능하다
  const cartHasWelcome = cartItems.some((item) =>
    (item?.variant?.product?.tags ?? []).some((tag) => tag?.value === WELCOME_MEMBERSHIP_TAG),
  );

  if (cartHasWelcome && customerId) {
    const { data: welcomeTags } = await query.graph({
      entity: 'product_tag',
      fields: ['id', 'products.id'],
      filters: { value: WELCOME_MEMBERSHIP_TAG },
    });
    const welcomeProductIds = new Set<string>(
      (welcomeTags ?? []).flatMap((t: any) => (t.products ?? []).map((p: any) => p.id as string)),
    );

    // 고객별 주문 전체 스캔. 웰컴 카트일 때만 타므로 대부분의 주문엔 영향 없음.
    // 주문 이력이 수백 건인 고객이 웰컴을 담는 극단 케이스에서만 느려질 수 있음.
    const { data: customerOrders } = await query.graph({
      entity: 'order',
      fields: ['id', 'canceled_at', 'items.product_id'],
      filters: { customer_id: customerId },
    });

    const hasOpenWelcomeOrder = (customerOrders ?? []).some(
      (order: any) =>
        !order.canceled_at && (order.items ?? []).some((item: any) => welcomeProductIds.has(item.product_id)),
    );

    if (hasOpenWelcomeOrder) {
      throw new MedusaError(
        MedusaError.Types.NOT_ALLOWED,
        WELCOME_LIMIT_MESSAGE,
      );
    }
  }

  // TEMP: 재고 부족 주문 차단을 주문 완료 플로우에서 임시 비활성화.
  // const { data: carts } = await query.graph(
  //   {
  //     entity: 'cart',
  //     fields: [
  //       'id',
  //       'region_id',
  //       'sales_channel_id',
  //       'items.id',
  //       'items.quantity',
  //       'items.title',
  //       'items.variant.id',
  //       'items.variant.title',
  //       'items.variant.manage_inventory',
  //       'items.variant.allow_backorder',
  //       'items.variant.product.id',
  //       'items.variant.product.title',
  //     ],
  //     filters: {
  //       id: cart.id,
  //     },
  //   },
  //   {
  //     throwIfKeyNotFound: true,
  //   },
  // );
  //
  // const fullCart = carts[0];
  //
  // // 카트가 없거나 아이템이 없으면 통과
  // if (!fullCart || !fullCart.items?.length) {
  //   return;
  // }
  //
  // const items = fullCart.items;
  //
  // const inventoryItems = items
  //   .map((item: any) => ({
  //     variant_id: item?.variant?.id,
  //     quantity: item?.quantity,
  //   }))
  //   .filter((item: any) => item.variant_id && item.quantity > 0);
  //
  // const variants = items
  //   .map((item: any) => item?.variant)
  //   .filter(Boolean)
  //   .map((variant: any) => ({
  //     id: variant.id,
  //     manage_inventory: variant.manage_inventory,
  //     allow_backorder: variant.allow_backorder,
  //     product: variant.product ? { title: variant.product.title } : null,
  //   }));
  //
  // if (!inventoryItems.length || !variants.length) {
  //   return;
  // }
  //
  // const outOfStockItems = await getInventoryValidationFailures(
  //   {
  //     items: inventoryItems,
  //     variants,
  //   },
  //   container,
  // );
  //
  // // 재고 부족 상품이 있으면 에러 메시지 + 프론트용 payload(variant_ids)로 MedusaError 던지기
  // if (outOfStockItems.length) {
  //   const titles = outOfStockItems.map((i) => i.title).filter(Boolean);
  //   const userMessage =
  //     titles.length === 1
  //       ? `${titles[0]} 상품의 재고가 부족합니다. 상품을 다시 확인해주세요.`
  //       : `${titles.join(', ')} 상품들의 재고가 부족합니다. 상품을 다시 확인해주세요.`;
  //
  //   // API 응답에는 code/type/message만 나가므로, 프론트에서 variant_id로 정확히 식별할 수 있게 message 끝에 JSON 붙임
  //   const payload = {
  //     out_of_stock_variant_ids: outOfStockItems.map((i) => i.variant_id),
  //     out_of_stock_titles: titles,
  //   };
  //   const msg = `${userMessage}\n${JSON.stringify(payload)}`;
  //
  //   throw new MedusaError(MedusaError.Types.INVALID_DATA, msg);
  // }
  //
  // // 재고 부족이 없으면 통과

  // 모든 사전 검증을 통과한 뒤 구매 수량을 선점한다. 쿠폰 소모는 기존 순서대로 마지막이다.
  const purchase = await reservePurchaseLimitsForCart(
    {
      id: cart.id,
      completedAt: cart.completed_at,
      customer: cart.customer,
      items: cart.items,
      projectedItems: fullCart?.items,
    },
    runId,
    container,
  );

  try {
    const consumed = await consumeCouponGrantsForCart(
      promotionMetaService,
      { cart_id: cart.id, customer_id: customerId, now: new Date() },
      consumeRequests,
    );
    const compensation: CompleteCartCompensation = purchase ? { ...consumed, purchase } : consumed;
    return new StepResponse(undefined, compensation);
  } catch (error) {
    // 쿠폰 소모에서 실패하면 이 훅은 보상 입력을 반환하지 못하므로 이미 잡은 선점을 여기서 해제한다.
    try {
      await restorePurchaseLimitClaims(purchase, container);
    } catch {
      container.resolve(ContainerRegistrationKeys.LOGGER).warn(`[purchase-limit] Compensation failed for cart ${cart.id}`);
    }
    throw error;
  }
}, async (compensation, { container }) => {
  await restoreCompleteCartCompensation(compensation, container);
});
