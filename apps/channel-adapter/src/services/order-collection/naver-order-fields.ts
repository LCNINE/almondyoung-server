import { z } from 'zod';
import type { ShippingAddress } from '@packages/event-contracts/streams';
import { ClaimStatusSchema, ProductOrderStatusSchema } from '../../zods/naver/naver-core.zod';

/**
 * 네이버 상품주문 상세의 **우리가 읽는 부분만** 좁힌 모양. 네이버 응답 해석은 이 파일 한 곳에서 한다.
 *
 * `looseObject` 인 것이 요점이다: 모르는 필드는 통과시키고, **우리가 의존하는 필드가 없으면
 * throw** 한다. 삼키면 라인이 조용히 빠진 주문이 Core 로 들어간다.
 *
 * 근거는 공식 Q&A 다(`github.com/commerce-api-naver/commerce-api/discussions/<번호>`):
 * - `itemNo` — 조합형·표준형 옵션은 옵션 ID, 추가상품은 추가상품 ID, 나머지는 채널상품번호(3595). 리스팅 조회 키다.
 *   직접입력형 옵션은 구분하지 못한다(채널상품번호가 온다).
 * - `initialQuantity`·`initialPaymentAmount` 는 주문 시점 값이라 클레임으로 안 바뀌고, `remainQuantity` 는 클레임이
 *   **완료된 뒤에만** 줄어든다(1773·3300). `quantity`·`totalPaymentAmount` 는 제거 예고된 옛 이름이라 없을 때만 읽는다.
 * - `currentClaim.cancel.requestQuantity` 는 **이번 클레임** 수량이다(1775). 없으면 전체 수량에 대한 요청이다(2885).
 *   최상위 `cancel` 은 지원 종료 예정이라 읽지 않는다(3300).
 * - `giftReceivingStatus` 는 선물하기 주문에만 온다. 수락 전에는 배송지가 `null` 일 수 있고 옵션도 바뀔 수 있다(15).
 * - 배송비는 같은 `packageNumber` 의 상품주문마다 같은 값이 반복된다(2805). 부과액은
 *   `deliveryFeeAmount + sectionDeliveryFee - deliveryDiscountAmount` 다(4100).
 *
 * 실제 주문 읽기 점검(`scripts/ops/naver-rehearsal`, 2026-12-31)으로 확인한 것:
 * - `shippingMemo`(배송 메모)·`productOption`(옵션명)·`packageNumber` 이름이 맞다.
 * - `unitPrice` 에는 옵션 추가금이 들어 있지 않다. `initialProductAmount = (unitPrice + optionPrice) × 수량` 이고
 *   `optionPrice` 는 음수일 수 있다.
 *
 * 클레임 칸은 없거나 `null` 이어도 throw 하지 않는다 — 클레임이 없는 주문이 대부분이다.
 * 있는데 모양이 틀리면(예: 수량이 문자열) throw 한다 — 틀린 수량으로 조용히 취소하지 않는다.
 */
/** 숫자로 와도 식별자로만 쓰므로 문자열로 바꿔 쓴다. */
const IdSchema = z.union([z.string().min(1), z.number()]);

const OrderSchema = z.looseObject({
  orderId: z.string().min(1),
  paymentDate: z.string().optional(),
  ordererName: z.string().optional(),
  ordererTel: z.string().optional(),
});

const ShippingAddressSchema = z.looseObject({
  name: z.string().optional(),
  tel1: z.string().optional(),
  zipCode: z.string().optional(),
  baseAddress: z.string().optional(),
  detailedAddress: z.string().optional(),
});

const ProductOrderSchema = z.looseObject({
  productOrderId: z.string().min(1),
  productOrderStatus: ProductOrderStatusSchema,
  claimStatus: ClaimStatusSchema.optional(),
  placeOrderStatus: z.string().nullish(),
  giftReceivingStatus: z.string().nullish(),
  itemNo: IdSchema,
  originalProductId: IdSchema.nullish(),
  productName: z.string().optional(),
  productOption: z.string().nullish(),
  initialQuantity: z.number().int().nonnegative().nullish(),
  remainQuantity: z.number().int().nonnegative().nullish(),
  quantity: z.number().int().nonnegative().nullish(),
  unitPrice: z.number().nonnegative(),
  /** 옵션 추가금. 음수면 기본가보다 싼 옵션이다. */
  optionPrice: z.number().nullish(),
  initialPaymentAmount: z.number().nonnegative().nullish(),
  totalPaymentAmount: z.number().nonnegative().nullish(),
  packageNumber: IdSchema.nullish(),
  deliveryFeeAmount: z.number().nonnegative().nullish(),
  sectionDeliveryFee: z.number().nonnegative().nullish(),
  deliveryDiscountAmount: z.number().nonnegative().nullish(),
  shippingAddress: ShippingAddressSchema.nullish(),
  shippingMemo: z.string().nullish(),
  claimId: IdSchema.nullish(),
  /** 예: `CANCEL`. */
  claimType: z.string().min(1).nullish(),
});

/** `quantityClaimCompatibility=true` 로 조회할 때만 온다 (discussions/1773). */
const CurrentClaimSchema = z.looseObject({
  cancel: z
    .looseObject({
      requestQuantity: z.number().int().nonnegative().nullish(),
    })
    .nullish(),
});

const ProductOrderInfoSchema = z.looseObject({
  order: OrderSchema,
  productOrder: ProductOrderSchema,
  currentClaim: CurrentClaimSchema.nullish(),
});

export interface NaverProductOrderInfo {
  orderId: string;
  productOrderId: string;
  productOrderStatus: z.infer<typeof ProductOrderStatusSchema>;
  claimStatus?: z.infer<typeof ClaimStatusSchema>;
  /** 발주확인 상태. `OK` 면 확인됨이고 `NOT_YET`·`CANCEL`(해제)이면 아직이다. */
  placeOrderStatus?: string;
  /** 선물하기 주문을 받는 사람이 아직 수락하지 않았다 — 배송지·옵션이 확정 전이다. */
  awaitingGiftAcceptance: boolean;
  /** 클레임 식별. 클레임 요청마다 다르다(discussions/2885). 취소요청의 중복 판정 키(`channelRequestKey`)에 들어간다. */
  claimId?: string;
  /** 클레임 종류(예: `CANCEL`). */
  claimType?: string;
  /** **이번** 취소 클레임의 수량(`currentClaim.cancel.requestQuantity`). 누적이 아니다. */
  cancelClaimQuantity?: number;
  /** 리스팅 조회 키 = `itemNo`. */
  channelProductId: string;
  /** 원상품번호. 재고 API 가 요구한다. */
  parentProductId?: string;
  /** 상품명 뒤에 옵션명을 붙인 것 — 미매핑 화면에서 어느 옵션인지 보고 연결한다. */
  productName: string;
  /** 주문 시점 수량. 클레임으로 바뀌지 않는다. */
  quantity: number;
  /** 완료된 클레임을 뺀 지금 수량. */
  remainQuantity?: number;
  /** 옵션 추가금을 더한 한 개 값. 할인 전이다. */
  unitPrice: number;
  lineTotal: number;
  /** 묶음배송 번호. 배송비는 이 번호마다 한 번만 센다. */
  packageNumber?: string;
  shippingFee: number;
  paymentDate?: string;
  shippingAddress: ShippingAddress;
}

export function parseNaverProductOrderInfo(raw: unknown): NaverProductOrderInfo {
  const { order, productOrder, currentClaim } = ProductOrderInfoSchema.parse(raw);
  const quantity = productOrder.initialQuantity ?? productOrder.quantity;
  if (quantity == null) {
    throw new Error(`네이버 상품주문 ${productOrder.productOrderId} 해석 실패 — 수량(initialQuantity·quantity)이 없다`);
  }
  const unitPrice = productOrder.unitPrice + (productOrder.optionPrice ?? 0);
  const cancelClaimQuantity = currentClaim?.cancel?.requestQuantity;
  const address = productOrder.shippingAddress;
  const deliveryNote = productOrder.shippingMemo?.trim();
  const productName = productOrder.productName ?? productOrder.productOrderId;
  const productOption = productOrder.productOption?.trim();

  return {
    orderId: order.orderId,
    productOrderId: productOrder.productOrderId,
    productOrderStatus: productOrder.productOrderStatus,
    ...(productOrder.claimStatus ? { claimStatus: productOrder.claimStatus } : {}),
    ...(productOrder.placeOrderStatus ? { placeOrderStatus: productOrder.placeOrderStatus } : {}),
    awaitingGiftAcceptance: productOrder.giftReceivingStatus === 'WAIT_FOR_RECEIVING',
    ...(productOrder.claimId != null ? { claimId: String(productOrder.claimId) } : {}),
    ...(productOrder.claimType != null ? { claimType: productOrder.claimType } : {}),
    ...(cancelClaimQuantity != null ? { cancelClaimQuantity } : {}),
    channelProductId: String(productOrder.itemNo),
    ...(productOrder.originalProductId != null ? { parentProductId: String(productOrder.originalProductId) } : {}),
    productName: productOption ? `${productName} (${productOption})` : productName,
    quantity,
    ...(productOrder.remainQuantity != null ? { remainQuantity: productOrder.remainQuantity } : {}),
    unitPrice,
    lineTotal: productOrder.initialPaymentAmount ?? productOrder.totalPaymentAmount ?? unitPrice * quantity,
    ...(productOrder.packageNumber != null ? { packageNumber: String(productOrder.packageNumber) } : {}),
    shippingFee: Math.max(
      0,
      (productOrder.deliveryFeeAmount ?? 0) +
        (productOrder.sectionDeliveryFee ?? 0) -
        (productOrder.deliveryDiscountAmount ?? 0),
    ),
    ...(order.paymentDate ? { paymentDate: order.paymentDate } : {}),
    shippingAddress: {
      recipientName: address?.name ?? order.ordererName ?? 'Unknown',
      phone: address?.tel1 ?? order.ordererTel ?? '',
      postalCode: address?.zipCode ?? '',
      roadAddress: address?.baseAddress ?? '',
      detailAddress: address?.detailedAddress ?? '',
      ...(deliveryNote ? { deliveryNote } : {}),
    },
  };
}
