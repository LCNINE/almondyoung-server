// 임시: WMS 출고가 시작되면 지운다(셀메이트 송장 업로드)
import { and, asc, eq, isNull } from 'drizzle-orm';
import { BadRequestError } from '@app/shared';
import { DbTx, wmsTables } from '../../inventory/schema/inventory.schema';

/** 취소 커널이 셀메이트로 나간 상품을 거절할 때 던진다 — 주문 편집이 다른 400 과 구별한다 */
export class SellmateShippedError extends BadRequestError {}

/** 무효가 아닌 업로드 송장. `items` 가 비면 담긴 상품을 모르는 송장이다 */
export interface UploadedWaybill {
  id: string;
  items: { salesOrderLineId: string; quantity: number }[];
}

interface NamedQuantity {
  productName: string;
  quantity: number;
}

export interface UploadedWaybillFacts {
  /** 취소하려는 수량 중 송장에 담긴 몫 */
  shippedLines: NamedQuantity[];
  /** 취소하려는 수량 중 송장에 담기지 않은 몫 */
  unsentLines: NamedQuantity[];
  /** 담긴 상품을 모르는 송장 수 */
  unknownCount: number;
}

/** 읽기만 한다 */
export async function loadUploadedWaybills(tx: DbTx, salesOrderId: string): Promise<UploadedWaybill[]> {
  const U = wmsTables.sellmateWaybills;
  const I = wmsTables.sellmateWaybillItems;
  const rows = await tx
    .select({ id: U.id, salesOrderLineId: I.salesOrderLineId, quantity: I.quantity })
    .from(U)
    .leftJoin(I, eq(I.waybillId, U.id))
    .where(and(eq(U.salesOrderId, salesOrderId), isNull(U.voidedAt)))
    .orderBy(asc(U.id), asc(I.salesOrderLineId));
  const byId = new Map<string, UploadedWaybill>();
  for (const { id, salesOrderLineId, quantity } of rows) {
    const waybill = byId.get(id) ?? { id, items: [] };
    if (salesOrderLineId !== null && quantity !== null) waybill.items.push({ salesOrderLineId, quantity });
    byId.set(id, waybill);
  }
  return [...byId.values()];
}

/**
 * 취소할 줄이 업로드 송장에 담겨 있는지. 아직 안 보낸 수량부터 취소한다고 보고, 그걸 넘는 만큼만 «담긴 상품»으로 센다.
 * `lines` 에 core 가 더한 줄은 넣지 않는다 — 그 줄은 셀메이트가 아니라 우리 창고가 보낸다
 */
export function uploadedWaybillsOf(
  lines: { salesOrderLineId: string; productName: string; quantity: number; remaining: number }[],
  waybills: UploadedWaybill[],
): UploadedWaybillFacts | null {
  if (waybills.length === 0 || lines.length === 0) return null;

  const sentByLine = new Map<string, number>();
  for (const item of waybills.flatMap((waybill) => waybill.items)) {
    sentByLine.set(item.salesOrderLineId, (sentByLine.get(item.salesOrderLineId) ?? 0) + item.quantity);
  }

  const shippedLines: NamedQuantity[] = [];
  const unsentLines: NamedQuantity[] = [];
  for (const { salesOrderLineId, productName, quantity, remaining } of lines) {
    const unsent = Math.min(quantity, Math.max(0, remaining - (sentByLine.get(salesOrderLineId) ?? 0)));
    if (unsent > 0) unsentLines.push({ productName, quantity: unsent });
    if (quantity > unsent) shippedLines.push({ productName, quantity: quantity - unsent });
  }

  return {
    shippedLines,
    unsentLines,
    unknownCount: waybills.filter((waybill) => waybill.items.length === 0).length,
  };
}

function listOf(lines: NamedQuantity[]): string {
  return lines.map((line) => `${line.productName} ${line.quantity}개`).join(', ');
}

/** 운영자 취소 거절 문구 — 담긴 상품이 없으면 null. 미리보기와 취소 커널이 같은 문구를 쓴다 */
export function sellmateShippedRefusal(facts: UploadedWaybillFacts | null, hasWalletPayment: boolean): string | null {
  if (!facts || facts.shippedLines.length === 0) return null;
  return [
    `셀메이트로 이미 나간 상품은 취소할 수 없습니다 — ${listOf(facts.shippedLines)}.`,
    ...(facts.unsentLines.length > 0
      ? [`아직 안 나간 ${listOf(facts.unsentLines)}는 상품과 수량을 골라 따로 취소하세요.`]
      : []),
    '물건 회수는 셀메이트에서 하세요.',
    hasWalletPayment
      ? '환불은 환불 권한이 있는 관리자가 결제 상세에서 합니다.'
      : '돌려줄 돈은 계좌로 보내고 CS 기록에 남기세요.',
    '송장을 잘못 올렸으면 송장번호 업로드에서 무효로 바꾼 뒤 취소하세요.',
  ].join(' ');
}
