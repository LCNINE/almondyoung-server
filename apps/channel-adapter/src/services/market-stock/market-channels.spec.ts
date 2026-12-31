import { parseMarketChannels } from './market-channels';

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
