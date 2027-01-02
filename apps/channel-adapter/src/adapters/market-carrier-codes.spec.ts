import { CARRIERS } from '@packages/event-contracts/streams/carriers';
import { CoupangDeliveryCompanyCodeSchema } from '../zods/coupang/coupang-common.zod';
import { DeliveryCompanyCodeSchema } from '../zods/naver/naver-core.zod';
import { coupangCarrierCode, marketCarrierCode, naverCarrierCode } from './market-carrier-codes';

const table = (resolve: (code: string) => string | null): Record<string, string> => {
  const codes: Record<string, string> = {};
  for (const carrier of CARRIERS) {
    const code = resolve(carrier);
    if (code) codes[carrier] = code;
  }
  return codes;
};

describe('마켓 택배사 코드표 (#1136)', () => {
  it('네이버: 아는 택배사만 코드가 있고 나머지는 수동이다', () => {
    expect(table(naverCarrierCode)).toEqual({
      CJ: 'CJGLS',
      CJGLS: 'CJGLS',
      HANJIN: 'HANJIN',
      LOTTE: 'HYUNDAI',
      LOGEN: 'KGB',
      KDEXP: 'KDEXP',
    });
  });

  it('쿠팡: 코드를 확인하지 못한 롯데·로젠은 수동이다', () => {
    expect(table(coupangCarrierCode)).toEqual({
      CJ: 'CJGLS',
      CJGLS: 'CJGLS',
      HANJIN: 'HANJIN',
      KDEXP: 'KDEXP',
    });
  });

  it('보내는 값은 모두 그 마켓의 코드표에 있고 «기타»가 아니다', () => {
    for (const code of Object.values(table(naverCarrierCode))) {
      expect(DeliveryCompanyCodeSchema.options).toContain(code);
      expect(code).not.toBe('CH1');
    }
    for (const code of Object.values(table(coupangCarrierCode))) {
      expect(CoupangDeliveryCompanyCodeSchema.options).toContain(code);
      expect(code).not.toBe('OTHER');
    }
  });

  it.each(['UNKNOWN', '', 'DEFAULT', 'toString', '__proto__'])(
    '목록에 없는 코드 %p 는 다른 택배사로 바꾸지 않는다',
    (code) => {
      expect(marketCarrierCode('naver_smartstore', code)).toBeNull();
      expect(marketCarrierCode('coupang', code)).toBeNull();
    },
  );
});
