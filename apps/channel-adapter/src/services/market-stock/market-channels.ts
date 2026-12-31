/** 우리가 재고를 맞춰야 하는 외부 마켓 (#1246). 자사몰(Medusa)은 재고 이벤트로 따로 맞춘다. */
export const MARKET_CHANNELS = ['naver', 'coupang'] as const;
export type MarketChannel = (typeof MARKET_CHANNELS)[number];

/** `MARKET_STOCK_OBSERVE_CHANNELS`(쉼표 목록)를 읽는다. 모르는 이름은 던진다. */
export function parseMarketChannels(raw: string | undefined): MarketChannel[] {
  const names = (raw ?? '')
    .split(',')
    .map((name) => name.trim())
    .filter((name) => name !== '');
  const unknown = names.filter((name) => !MARKET_CHANNELS.some((channel) => channel === name));
  if (unknown.length > 0) throw new Error(`모르는 마켓 채널: ${unknown.join(', ')}`);
  return MARKET_CHANNELS.filter((channel) => names.includes(channel));
}
