import type { NaverOriginProduct, NaverStockOption } from '../../zods/naver/naver.product.zod';

export type NaverStockTarget =
  | { kind: 'combination' | 'standard'; id: number; usable: boolean }
  | { kind: 'product' } // 채널상품번호가 맞는지는 writer 가 확인한다
  | { kind: 'unsupported'; reason: string };

const unsupported = (reason: string): NaverStockTarget => ({ kind: 'unsupported', reason });

/** 모르는 모양은 `unsupported` 다 — 짐작해서 쓰면 한 품목의 수량이 다른 옵션에 들어간다. */
export function resolveNaverStockTarget(product: NaverOriginProduct, channelItemId: string): NaverStockTarget {
  const optionInfo = product.detailAttribute.optionInfo;
  if (optionInfo?.optionSimple?.length) return unsupported('단독형 옵션은 네이버에 옵션별 재고가 없습니다');

  const find = (options: NaverStockOption[]) => options.find((option) => String(option.id) === channelItemId);
  const toTarget = (kind: 'combination' | 'standard', option: NaverStockOption | undefined): NaverStockTarget =>
    option ? { kind, id: option.id, usable: option.usable } : unsupported('이 상품에 없는 옵션입니다');

  if (optionInfo?.optionCombinations?.length) return toTarget('combination', find(optionInfo.optionCombinations));
  if (optionInfo?.optionStandards?.length) {
    const option = find(optionInfo.optionStandards);
    if (option && !optionInfo.useStockManagement) return unsupported('표준형 옵션의 재고 관리가 꺼져 있습니다');
    return toTarget('standard', option);
  }
  return { kind: 'product' };
}
