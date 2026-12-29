import type { UploadedWaybill } from '../order-edit-target.reader';
import type { OrderEditEffect } from '../order-edit.types';

/** 취소 미리보기가 안내에 쓰는 사실만 모은 것 — 처리기가 DB 를 읽어 채운다 */
export interface CancelPreviewFacts {
  /**
   * cancellationCapabilityOf(채널).cancel — 'seller_center' 는 여기 오기 전에 거절된다. 'free' 는 고른 줄이 모두 core 가 더한 0원 줄이라
   * 채널과 상관없이 core 가 돈 없이 취소한다(K7 돈 없는 취소)
   */
  route: 'command' | 'core' | 'free';
  scope: 'full' | 'partial';
  /** 운영자 전체 취소인데 이미 나간 몫이 있어 남은 것만 취소된다(자사몰) */
  convertedFromFull: boolean;
  lines: { productName: string; quantity: number }[];
  alreadyRefundedAmount: number | null;
  /** 수기 주문 일부 취소의 환불 추정액(calculatePartialCancellationRefund) — 전체 취소면 null */
  coreEstimate: number | null;
  livePrints: number;
  boxesInWork: number;
  /** 임시: WMS 출고가 시작되면 지운다. 업로드 송장이 없으면 null */
  uploadedWaybills: UploadedWaybillFacts | null;
}

export interface UploadedWaybillFacts {
  /** 이번에 취소하는 수량 중 송장에 담긴 몫 */
  shippedLines: { productName: string; quantity: number }[];
  /** 담긴 상품을 모르는 송장 수 */
  unknownCount: number;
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

  return {
    shippedLines: lines.flatMap((line) => {
      const unsent = Math.max(0, line.remaining - (sentByLine.get(line.salesOrderLineId) ?? 0));
      const quantity = line.quantity - unsent;
      return quantity > 0 ? [{ productName: line.productName, quantity }] : [];
    }),
    unknownCount: waybills.filter((waybill) => waybill.items.length === 0).length,
  };
}

function uploadedWaybillEffects({ shippedLines, unknownCount }: UploadedWaybillFacts): OrderEditEffect[] {
  const effects: OrderEditEffect[] = [];

  if (shippedLines.length > 0) {
    const names = shippedLines.map((line) => `${line.productName} ${line.quantity}개`).join(', ');
    effects.push({
      text: `셀메이트 송장에 담긴 상품입니다 — ${names}. 이미 나갔는지 확인하세요. 취소해도 보낸 물건은 돌아오지 않습니다`,
      tone: 'loss',
    });
  }
  if (unknownCount > 0) {
    effects.push({
      text: `셀메이트 송장 ${unknownCount}건은 담긴 상품을 알 수 없습니다. 고른 상품이 이미 나갔는지 확인하세요`,
      tone: 'loss',
    });
  }

  return effects.length > 0 ? effects : [{ text: '고른 상품은 셀메이트 송장에 담겨 있지 않습니다', tone: 'neutral' }];
}

/** 금액을 «1,234,567원» 으로 — Intl 을 쓰지 않는다 */
export function formatWon(amount: number): string {
  const sign = amount < 0 ? '-' : '';
  const digits = String(Math.trunc(Math.abs(amount)));
  const grouped = digits.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${sign}${grouped}원`;
}

/** 취소 미리보기가 보여 줄 결과 안내 — 순서는 고정이다 */
export function cancelEffects(facts: CancelPreviewFacts): OrderEditEffect[] {
  const effects: OrderEditEffect[] = [];

  if (facts.scope === 'full') {
    effects.push({ text: '주문 전체를 취소합니다', tone: 'neutral' });
  }
  if (facts.convertedFromFull) {
    effects.push({ text: '이미 나간 상품이 있어 남은 것만 취소합니다', tone: 'loss' });
  }
  for (const line of facts.lines) {
    effects.push({ text: `${line.productName} ${line.quantity}개를 취소합니다`, tone: 'neutral' });
  }
  if (facts.uploadedWaybills) effects.push(...uploadedWaybillEffects(facts.uploadedWaybills));

  if (facts.route === 'free') {
    effects.push({ text: '더한 줄이라 돌려줄 돈이 없습니다', tone: 'neutral' });
  } else if (facts.route === 'command') {
    effects.push({
      text: '결제한 수단으로 자동 환불됩니다. 따로 계좌이체하지 마세요',
      tone: 'loss',
    });
    if (facts.alreadyRefundedAmount !== null) {
      effects.push({
        text: `이미 돌려준 ${formatWon(facts.alreadyRefundedAmount)}은 자동 환불에서 뺍니다`,
        tone: 'neutral',
      });
    }
  } else {
    const transfer = '이체한 뒤 [수동 환불 완료]를 누르세요';
    if (facts.coreEstimate !== null) {
      effects.push({
        text: `송금 대기 ${formatWon(facts.coreEstimate)}(추정)이 남습니다. ${transfer}`,
        tone: 'loss',
      });
    } else {
      effects.push({ text: `환불 결정 대기로 남습니다. ${transfer}`, tone: 'loss' });
    }
  }

  if (facts.livePrints > 0) {
    effects.push({
      text: `인쇄물 ${facts.livePrints}건을 업체에서 먼저 취소합니다 — 제작에 들어갔으면 취소가 거절됩니다`,
      tone: 'loss',
    });
  }
  if (facts.boxesInWork > 0) {
    effects.push({
      text: `송장·작업이 걸린 상자 ${facts.boxesInWork}개는 송장을 무효로 하고 취소합니다 — 배치 작업 중이면 작업에서 빠진 뒤 끝납니다`,
      tone: 'loss',
    });
  }

  return effects;
}
