/** 우리가 재고를 맞춰야 하는 외부 마켓 (#1246). 자사몰(Medusa)은 재고 이벤트로 따로 맞춘다. */
export const MARKET_CHANNELS = ['naver', 'coupang'] as const;
export type MarketChannel = (typeof MARKET_CHANNELS)[number];

/** `observe` 는 보낼 값을 정해 남기기만 하고, `act` 는 마켓에 보낸다. */
export type MarketStockMode = 'observe' | 'act';

/** 쉼표로 나눈 채널 목록을 읽는다. 모르는 이름은 던진다. */
export function parseMarketChannels(raw: string | undefined): MarketChannel[] {
  const names = (raw ?? '')
    .split(',')
    .map((name) => name.trim())
    .filter((name) => name !== '');
  const unknown = names.filter((name) => !MARKET_CHANNELS.some((channel) => channel === name));
  if (unknown.length > 0) throw new Error(`모르는 마켓 채널: ${unknown.join(', ')}`);
  return MARKET_CHANNELS.filter((channel) => names.includes(channel));
}

/** `MARKET_STOCK_OBSERVE_CHANNELS`·`MARKET_STOCK_ACT_CHANNELS` 를 읽는다. 두 목록에 다 있으면 `act` 다. */
export function marketStockModes(
  observe: string | undefined,
  act: string | undefined,
): Map<MarketChannel, MarketStockMode> {
  const observed = parseMarketChannels(observe);
  const acting = parseMarketChannels(act);
  return new Map([
    ...observed.map((channel): [MarketChannel, MarketStockMode] => [channel, 'observe']),
    ...acting.map((channel): [MarketChannel, MarketStockMode] => [channel, 'act']),
  ]);
}
