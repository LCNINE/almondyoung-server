import { validateChannelAdapterEnv } from './env.validation';

const env = (overrides: Record<string, string>) => ({
  DATABASE_URL: 'postgresql://localhost/channel_adapter',
  KAFKA_CLIENT_ID_PREFIX: 'channel-adapter',
  KAFKA_BROKERS: 'localhost:9092',
  KAFKA_GROUP_ID: 'channel-adapter-test',
  NAVER_API_ENDPOINT: 'https://naver.example',
  NAVER_CLIENT_ID: '1',
  NAVER_CLIENT_SECRET: '1',
  COUPANG_ACCESS_KEY: '1',
  COUPANG_SECRET_KEY: '1',
  COUPANG_VENDOR_ID: '1',
  MEDUSA_API_URL: 'https://medusa.example',
  MEDUSA_API_KEY: '1',
  ...overrides,
});

describe('MARKET_STOCK_OBSERVE_CHANNELS', () => {
  beforeEach(() => jest.spyOn(console, 'error').mockImplementation(() => undefined));
  afterEach(() => jest.restoreAllMocks());

  it.each(['', 'naver', 'naver, coupang'])('받는다: «%s»', (value) => {
    expect(() => validateChannelAdapterEnv(env({ MARKET_STOCK_OBSERVE_CHANNELS: value }))).not.toThrow();
  });

  it('모르는 채널 이름이면 기동을 거부한다', () => {
    expect(() => validateChannelAdapterEnv(env({ MARKET_STOCK_OBSERVE_CHANNELS: 'cupang' }))).toThrow();
  });
});

describe('MARKET_STOCK_ACT_CHANNELS', () => {
  let error: jest.SpyInstance;
  beforeEach(() => (error = jest.spyOn(console, 'error').mockImplementation(() => undefined)));
  afterEach(() => jest.restoreAllMocks());

  it.each(['', 'naver'])('받는다: «%s»', (value) => {
    expect(() => validateChannelAdapterEnv(env({ MARKET_STOCK_ACT_CHANNELS: value }))).not.toThrow();
  });

  it.each([
    ['cupang', 'cupang'],
    ['naver,coupang', 'coupang'],
  ])('모르거나 보낼 수 없는 채널이면 기동을 거부하고 이름을 알린다: «%s»', (value, refused) => {
    expect(() => validateChannelAdapterEnv(env({ MARKET_STOCK_ACT_CHANNELS: value }))).toThrow();
    expect(error).toHaveBeenCalledWith(expect.stringMatching(`MARKET_STOCK_ACT_CHANNELS.*${refused}`));
  });
});
