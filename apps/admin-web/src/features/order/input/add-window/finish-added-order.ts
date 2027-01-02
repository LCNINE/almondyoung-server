import {
  nothingToChangeText,
  tierBlockedText,
} from '@/features/order/allocation-tier/allocation-tier-copy';
import { toOperationReasonPayload } from '@/features/order/fulfillments/detail/operation-reasons';
import { orders } from '@/lib/api/domains';
import {
  orderWorkViewClient,
  type OrderWork,
} from '@/lib/api/domains/orders/order-work-view.client';
import type {
  ChangeAllocationTierRequest,
  SplitShipmentRequest,
} from '@/lib/types/dto/fulfillment';
import type { CreateSalesOrderDto } from '@/lib/types/dto/orders';
import { prefillOf, type OrderPrefill } from '../lib/prefill-from-order';

const TRIES = 15;
const WAIT_MS = 1000;

type Commands = {
  split: (request: {
    shipmentId: string;
    data: SplitShipmentRequest;
    idempotencyKey: string;
  }) => Promise<unknown>;
  changeTier: (request: {
    data: ChangeAllocationTierRequest;
    idempotencyKey: string;
  }) => Promise<unknown>;
  wait?: (ms: number) => Promise<unknown>;
};

const workOf = async (salesOrderId: string): Promise<OrderWork | undefined> =>
  (await orderWorkViewClient.batch([salesOrderId]))[0];

/** 상품이 둘 이상 든 상자에서 새 상자로 옮길 상품 하나 */
function nextSplit(work: OrderWork) {
  for (const box of work.boxes) {
    const lineIds = new Set(box.lines.map((line) => line.salesOrderLineId));

    if (box.supplierBox || box.status !== 'draft' || lineIds.size < 2) {
      continue;
    }

    const lineId = [...lineIds].pop();

    return {
      shipmentId: box.shipmentId,
      data: {
        ...toOperationReasonPayload('split', {
          reasonCode: 'other',
          otherText: '추가 주문을 상품별로 따로 보냄',
          note: '',
        }),
        expectedManifestVersion: box.manifestVersion,
        moves: box.lines
          .filter((line) => line.salesOrderLineId === lineId)
          .map((line) => ({
            shipmentLineId: line.shipmentLineId,
            expectedLineVersion: line.lineVersion,
            qty: line.qty,
          })),
      },
      idempotencyKey: crypto.randomUUID(),
    };
  }

  return null;
}

/** 출고주문은 저장 뒤 따로 만들어지므로 생길 때까지 기다려 상자를 나누고 보류한다. 못 하면 까닭을 던진다 */
export async function finishAddedOrder(
  salesOrderId: string,
  todo: { separate: boolean; hold: boolean },
  commands: Commands
): Promise<void> {
  if (!todo.separate && !todo.hold) {
    return;
  }

  const wait =
    commands.wait ??
    ((ms: number) => new Promise((resolve) => setTimeout(resolve, ms)));
  let work = await workOf(salesOrderId);

  const ready = () =>
    !!work?.fulfillmentOrderId && (!todo.separate || work.boxes.length > 0);

  for (let i = 1; i < TRIES && !ready(); i += 1) {
    await wait(WAIT_MS);
    work = await workOf(salesOrderId);
  }

  if (!work?.fulfillmentOrderId || !ready()) {
    throw new Error('아직 출고 상자가 만들어지지 않았습니다.');
  }

  // 나누기가 실패해도 주문이 나가지 않게 보류를 먼저 한다. 하나가 실패해도 나머지는 한다
  const failed: string[] = [];
  const attempt = async (name: string, run: () => Promise<void>) => {
    try {
      await run();
    } catch (error) {
      failed.push(
        `${name} : ${error instanceof Error ? error.message : '응답 없음'}`
      );
    }
  };
  const { fulfillmentOrderId } = work;

  if (todo.hold) {
    await attempt('보류하기', () => hold(fulfillmentOrderId, commands));
  }

  if (todo.separate) {
    await attempt('상자 나누기', () => separate(salesOrderId, commands));
  }

  if (failed.length > 0) {
    throw new Error(failed.join(', '));
  }
}

async function separate(salesOrderId: string, commands: Commands) {
  for (
    let work = await workOf(salesOrderId);
    work;
    work = await workOf(salesOrderId)
  ) {
    if (work.boxes.some((box) => box.otherOrders)) {
      throw new Error('다른 주문과 묶인 상자가 있습니다.');
    }

    const request = nextSplit(work);

    if (!request) {
      return;
    }

    await commands.split(request);
  }
}

async function hold(fulfillmentOrderId: string, commands: Commands) {
  const preview = await orders.fulfillmentOrder.previewAllocationTier({
    fulfillmentOrderId,
    tier: 'hold',
  });

  if (preview.blocked) {
    throw new Error(
      tierBlockedText(preview.blocked) ?? nothingToChangeText('hold')
    );
  }

  if (preview.nothingToChange) {
    return;
  }

  await commands.changeTier({
    data: {
      fulfillmentOrderId,
      tier: 'hold',
      previewToken: preview.token,
      ...toOperationReasonPayload('allocation_tier', {
        reasonCode: 'exclude_from_allocation',
        otherText: '',
        note: '',
      }),
    },
    idempotencyKey: crypto.randomUUID(),
  });
}

const recipientKey = (recipient: OrderPrefill['recipient']) =>
  JSON.stringify([
    recipient.name,
    recipient.phone,
    recipient.zip,
    recipient.addr1,
    recipient.addr2,
    recipient.msg,
    recipient.customsCode,
  ]);

const linesKey = (lines: { variantId: string; quantity: number }[]) =>
  lines
    .map((line) => `${line.variantId}:${Number(line.quantity)}`)
    .sort()
    .join('|');

/** 응답을 못 받은 저장이 실제로 됐는지 찾는다. 번호만 같은 다른 주문은 우리가 만든 것이 아니다 */
export async function findAddedOrderId(
  payload: CreateSalesOrderDto,
  /** 이 창이 만든 번호 그대로인가 */
  generatedNo = false
): Promise<string | null> {
  // 판매처 주문은 앞에 판매처 id 를 붙여 저장된다
  const channelOrderId = payload.manualVendorId
    ? `${payload.manualVendorId}:${payload.channelOrderId}`
    : payload.channelOrderId;
  const { data } = await orders.salesOrders.searchSalesOrders({
    channels: [payload.salesChannel],
    keyword: channelOrderId,
    keywordType: 'orderNo',
    limit: 100,
    offset: 0,
  });
  const id = data.find((order) => order.channelOrderId === channelOrderId)?.id;

  if (!id) {
    return null;
  }

  const { order, masked } = await orders.salesOrders.getSalesOrderForCopy(id);
  const sameLines =
    order.totalAmount === payload.totalAmount &&
    linesKey(order.lines) === linesKey(payload.lines);

  // 받는 분이 가려져 있으면 겹칠 수 없는 자동 번호만 우리 주문으로 본다
  const sameOwner = masked
    ? generatedNo
    : (order.memo ?? '') === (payload.memo ?? '') &&
      recipientKey(prefillOf(order).recipient) ===
        recipientKey(
          prefillOf({
            ...order,
            shippingAddress: JSON.stringify(payload.shippingAddress),
          }).recipient
        );

  return sameLines && sameOwner ? id : null;
}
