import { Injectable } from '@nestjs/common';
import { v4 as uuidv4 } from 'uuid';
import type { OrderCreatedPayload, OrderItem, SalesChannel } from '@packages/event-contracts/streams';
import { ChannelLineIdentityResolver, ResolvedLineIdentity } from './channel-line-identity.resolver';
import type { ChannelOrderSnapshot, LifecycleObservation } from './channel-order-source.interface';
import {
  CHANNEL_PRODUCT_IDENTIFICATION_FAILED,
  OrderCollectionFailureItem,
  OrderFetchItem,
  OrderFetchOutcome,
  OrderLifecycleEventItem,
} from './channel-order-provider.interface';

/**
 * 채널 원어 스냅샷 → Core 주문 처리 계약 (ADR-0031, 후보 2).
 *
 * 전에는 이 일이 채널별 provider 안에 있었다. 그래서 새 채널을 붙이는 비용이 "API 매핑" 이 아니라
 * "Core 계약 재구현" 이었다. 여기로 올라온 것은 채널과 무관한 것들뿐이다 — orderId 발급, 식별
 * 해석 정책, 격리 판단, payload 조립.
 *
 * **해시는 여기서 나온 값으로 계산한다.** `OrderFetchItem.changes` 는 저장된
 * `polling_change_hashes` 의 입력이므로 모양이 바뀌면 배포 직후 한 주기의 주문이 전부
 * `collected_order_modification_not_accepted` 로 격리되고, 그 사유는 replay 가 거부한다. 그래서
 * `changes` 는 채널 원어가 아니라 **번역 결과**(Core 계약 값)를 담는다 — 이 리팩터 전과 같은 값이다.
 */
@Injectable()
export class ChannelOrderTranslator {
  constructor(private readonly identityResolver: ChannelLineIdentityResolver) {}

  async translate(
    channel: SalesChannel,
    snapshot: ChannelOrderSnapshot,
  ): Promise<{ outcome: OrderFetchOutcome; lifecycle: OrderLifecycleEventItem[] }> {
    const eligibleForOrderCreation = snapshot.paymentState === 'accepted';
    const lifecycle = lifecycleItemsOf(snapshot);

    const resolutions = await Promise.all(snapshot.lines.map((line) => this.identityResolver.resolve(channel, line)));

    // 유료 주문 라인이 미식별이면 조용히 넘기지 않고 격리한다 (CONTEXT §채널 상품 식별 실패).
    // 이미 종결된 스냅샷(취소/환불 관측)은 판매주문을 만들지 않으므로 식별을 요구하지 않는다.
    // 취소된 라인은 판매주문을 만들지 않으므로 식별을 요구하지 않는다.
    const unidentified = snapshot.lines.flatMap((line, index) => {
      if (line.cancelled) return [];
      const resolution = resolutions[index];
      if (resolution.identified) return [];
      return [
        {
          lineId: line.channelOrderItemId,
          cause: resolution.cause,
          ...(line.channelProductId ? { channelProductId: line.channelProductId } : {}),
          productName: line.productName,
          quantity: line.quantity,
        },
      ];
    });

    if (eligibleForOrderCreation && unidentified.length > 0) {
      return {
        outcome: {
          kind: 'failure',
          failure: {
            externalOrderId: snapshot.externalOrderId,
            sourceUpdatedAt: snapshot.sourceUpdatedAt,
            reason: CHANNEL_PRODUCT_IDENTIFICATION_FAILED,
            affectedLineIds: unidentified.map((line) => line.lineId),
            affectedLines: unidentified,
            rawOrder: snapshot.raw,
          } satisfies OrderCollectionFailureItem,
        },
        lifecycle,
      };
    }

    const allItems = snapshot.lines.map((line, index) => {
      const resolution = resolutions[index];
      return {
        item: this.buildOrderItem(line, resolution.identified ? resolution.identity : null),
        cancelled: line.cancelled === true,
      };
    });
    // 계약에는 살아있는 라인만 넣는다. 해시는 전 라인으로 계산해 취소가 modification 으로 세지지 않게 한다.
    const items = allItems.filter((entry) => !entry.cancelled).map((entry) => entry.item);
    // almondDesignId·printFileId 는 해시 입력에서 뺀다 — 이미 수집된 주문의 해시가 배포로 바뀌어 오격리되는 걸 막는다.
    const changeItems = allItems.map(({ item }) => {
      const rest = { ...item };
      delete rest.almondDesignId;
      delete rest.printFileId;
      delete rest.addonGroupKey;
      delete rest.addonOfKey;
      return rest;
    });

    const createPayload: OrderCreatedPayload = {
      orderId: uuidv4(),
      externalOrderId: snapshot.externalOrderId,
      ...(snapshot.displayOrderNo != null ? { displayOrderNo: snapshot.displayOrderNo } : {}),
      salesChannel: channel,
      customerId: snapshot.customerId,
      ...(snapshot.email ? { email: snapshot.email } : {}),
      ...(snapshot.walletIntentId ? { walletIntentId: snapshot.walletIntentId } : {}),
      items,
      totalAmount: snapshot.amounts.total,
      subtotalAmount: snapshot.amounts.subtotal,
      shippingAmount: snapshot.amounts.shipping,
      discountAmount: snapshot.amounts.discount,
      ...(snapshot.amounts.points && snapshot.amounts.points > 0 ? { pointsAmount: snapshot.amounts.points } : {}),
      currency: snapshot.amounts.currency,
      shippingAddress: snapshot.shippingAddress,
      ...(snapshot.entrancePassword ? { entrancePassword: snapshot.entrancePassword } : {}),
      status: 'confirmed',
      createdAt: snapshot.createdAt,
    };

    const order: OrderFetchItem = {
      externalOrderId: snapshot.externalOrderId,
      sourceUpdatedAt: snapshot.sourceUpdatedAt,
      eligibleForOrderCreation,
      createPayload,
      changes: {
        items: changeItems,
        shippingAddress: snapshot.shippingAddress,
        // 취소가 modification 을 유발하지 않으려면 **금액도** 취소에 흔들리면 안 된다.
        // `items` 만 전 라인으로 두고 총액을 계약 총액(살아있는 라인 합)으로 두면, 라인 하나가
        // 취소되는 순간 해시가 바뀌어 `collected_order_modification_not_accepted` 로 오격리되고
        // 그 사유는 replay 가 거부한다. `allLinesTotal` 을 내지 않는 source(Medusa)는 `total`
        // 로 폴백하므로 해시 입력이 바이트 단위로 예전과 같다.
        totalAmount: snapshot.amounts.allLinesTotal ?? snapshot.amounts.total,
        // 우리 부분취소의 진행 기록(#1016 35번 PR-C). 있을 때만 — 없는 주문의 해시 입력은 예전과 바이트 단위로 같다.
        ...(snapshot.cancelRequests?.length ? { cancelRequests: snapshot.cancelRequests } : {}),
      },
      modifiedAt: snapshot.sourceUpdatedAt,
      modification: {
        lines: snapshot.lines.map((line) => ({
          channelOrderItemId: line.channelOrderItemId.trim() || null,
          channelProductId: line.channelProductId?.trim() || null,
          quantity: line.quantity,
          unitPrice: line.unitPrice,
          cancelled: line.cancelled === true,
        })),
        shippingAddress: snapshot.shippingAddress,
        ...(snapshot.cancelRequests?.length ? { cancelRequests: snapshot.cancelRequests } : {}),
        // 해시 입력(changes)엔 없다 — 취소는 lifecycle 이 알리고, 이 칸은 core 의 정산 중 요청을 닫는 근거일 뿐이다(PR 6 판정 3)
        ...(snapshot.orderCancelled ? { orderCancelled: true as const } : {}),
      },
    };

    return { outcome: { kind: 'order', order }, lifecycle };
  }

  /**
   * 미식별 라인도 계약 모양은 유지한다 — 이 라인들은 격리되지 않은 스냅샷(종결 관측)에서만
   * 나타나고, `changes` 해시의 입력으로만 쓰인다.
   */
  private buildOrderItem(
    line: ChannelOrderSnapshot['lines'][number],
    identity: ResolvedLineIdentity | null,
  ): OrderItem {
    const variantId = identity?.variantId ?? '';
    return {
      orderItemId: line.channelOrderItemId,
      skuId: variantId,
      masterId: identity?.masterId ?? '',
      versionId: identity?.versionId ?? '',
      variantId,
      // 매핑이 Core 판매상품명을 알려주면 그것을 쓴다. 창고·CS 화면이 채널마다 다른 이름을 보면
      // 운영이 갈리기 때문이다 (ADR-0031 결정 3).
      productName: identity?.productName ?? line.productName,
      ...(line.channelProductId ? { channelProductId: line.channelProductId } : {}),
      quantity: line.quantity,
      unitPrice: line.unitPrice,
      totalPrice: line.unitPrice * line.quantity,
      ...(line.fulfillmentKind ? { fulfillmentKind: line.fulfillmentKind } : {}),
      ...(line.requiresShipping !== undefined ? { requiresShipping: line.requiresShipping } : {}),
      ...(line.almondDesignId ? { almondDesignId: line.almondDesignId } : {}),
      ...(line.printFileId ? { printFileId: line.printFileId } : {}),
      ...(line.addonGroupKey ? { addonGroupKey: line.addonGroupKey } : {}),
      ...(line.addonOfKey ? { addonOfKey: line.addonOfKey } : {}),
    };
  }
}

type ObservedOrder = Pick<ChannelOrderSnapshot, 'externalOrderId' | 'sourceUpdatedAt' | 'lifecycle'>;

/** 관측만 옮긴다 — 줄 식별이 필요 없어 스냅샷이 없는 주문에도 쓴다. */
export function lifecycleItemsOf(order: ObservedOrder): OrderLifecycleEventItem[] {
  return order.lifecycle.map((observation) => toLifecycleItem(order, observation));
}

/**
 * 판별 유니온을 **분기해서** 옮긴다. 한 줄로 스프레드하면 `eventType` 과 `payload` 의 상관관계가
 * 풀려 캐스팅이 필요해지는데, 계약이 잡아 줄 것을 캐스팅으로 덮는 것이 ADR-0029 가 없애려던
 * 실패 모드 그 자체다.
 */
function toLifecycleItem(order: ObservedOrder, observation: LifecycleObservation): OrderLifecycleEventItem {
  const base = {
    externalOrderId: order.externalOrderId,
    sourceUpdatedAt: order.sourceUpdatedAt,
    eventKey: observation.eventKey,
    rawEvent: observation.rawEvent,
  };

  if (observation.eventType === 'OrderCancelled') {
    return { ...base, eventType: 'OrderCancelled', payload: observation.payload };
  }
  if (observation.eventType === 'OrderRefundCreated') {
    return { ...base, eventType: 'OrderRefundCreated', payload: observation.payload };
  }
  if (observation.eventType === 'ChannelCancelRequested') {
    return { ...base, eventType: 'ChannelCancelRequested', payload: observation.payload };
  }
  if (observation.eventType === 'ChannelReturnRequested') {
    return { ...base, eventType: 'ChannelReturnRequested', payload: observation.payload };
  }
  if (observation.eventType === 'ChannelReturnCancelled') {
    return { ...base, eventType: 'ChannelReturnCancelled', payload: observation.payload };
  }
  if (observation.eventType === 'ChannelReturnPrepaid') {
    return { ...base, eventType: 'ChannelReturnPrepaid', payload: observation.payload };
  }
  return { ...base, eventType: 'ChannelReturnSettled', payload: observation.payload };
}
