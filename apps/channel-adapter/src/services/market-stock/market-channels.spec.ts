import { marketStockModes, parseMarketChannels } from './market-channels';

describe('parseMarketChannels', () => {
  it('비어 있으면 아무 채널도 아니다', () => {
    for (const raw of [undefined, '', ' , ']) expect(parseMarketChannels(raw)).toEqual([]);
  });

  it('쉼표 목록을 읽는다', () => {
    expect(parseMarketChannels('naver, coupang,naver')).toEqual(['naver', 'coupang']);
  });

  it('모르는 이름은 던진다 — 오타가 «꺼짐»으로 보이면 켠 줄 안다', () => {
    expect(() => parseMarketChannels('naver,cupang')).toThrow('cupang');
  });
});

describe('marketStockModes', () => {
  it('목록마다 그 모드가 되고, 두 목록에 다 있으면 act 다', () => {
    expect(marketStockModes('naver,coupang', undefined)).toEqual(
      new Map([
        ['naver', 'observe'],
        ['coupang', 'observe'],
      ]),
    );
    expect(marketStockModes('naver,coupang', 'naver')).toEqual(
      new Map([
        ['naver', 'act'],
        ['coupang', 'observe'],
      ]),
    );
    expect(marketStockModes('', 'naver')).toEqual(new Map([['naver', 'act']]));
  });

  it('둘 다 비면 아무 채널도 아니다', () => {
    expect(marketStockModes(undefined, '').size).toBe(0);
  });

  it('`naver,coupang` 을 act 로 받는다', () => {
    expect(marketStockModes(undefined, 'naver,coupang')).toEqual(
      new Map([
        ['naver', 'act'],
        ['coupang', 'act'],
      ]),
    );
  });

  it('어느 목록이든 모르는 이름은 던진다', () => {
    expect(() => marketStockModes('cupang', undefined)).toThrow('cupang');
    expect(() => marketStockModes(undefined, 'never')).toThrow('never');
  });
});
