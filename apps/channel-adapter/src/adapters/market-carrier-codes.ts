import type { Carrier } from '@packages/event-contracts/streams/carriers';
import type { z } from 'zod';
import type { CoupangDeliveryCompanyCodeSchema } from '../zods/coupang/coupang-common.zod';
import type { DeliveryCompanyCode } from '../zods/naver/naver-core.zod';
import type { LegacyAdapterChannelType } from './channel-adapter.factory';

type CoupangDeliveryCompanyCode = z.infer<typeof CoupangDeliveryCompanyCodeSchema>;

/**
 * 우리 택배사 코드 → 마켓 코드 (#1136). `null` 은 «자동으로 보내지 않는다 — 사람이 마켓에서 등록한다».
 *
 * 기본값이 없다. 모르는 택배사를 다른 코드로 바꿔 보내면 마켓은 정상으로 받고, 고객이 배송조회를 할 때에야
 * 틀린 게 드러난다. 표가 계약 택배사(`CARRIERS`) 전부를 키로 요구하므로 택배사를 더하면 컴파일이 결정을 묻는다.
 */
const NAVER_CARRIER_CODES: Record<Carrier, DeliveryCompanyCode | null> = {
  CJ: 'CJGLS',
  CJGLS: 'CJGLS',
  HANJIN: 'HANJIN',
  LOTTE: 'HYUNDAI',
  LOGEN: 'KGB',
  KDEXP: 'KDEXP',
  EPOST: null,
  DAESIN: null,
  ILYANG: null,
  HDEXP: null,
  CVSNET: null,
  CUPOST: null,
  CHUNIL: null,
  KUNYOUNG: null,
};

const COUPANG_CARRIER_CODES: Record<Carrier, CoupangDeliveryCompanyCode | null> = {
  CJ: 'CJGLS',
  CJGLS: 'CJGLS',
  HANJIN: 'HANJIN',
  KDEXP: 'KDEXP',
  // 쿠팡 공식 코드표로 확인하지 못했다(`LOTTE`/`HYUNDAI`, `LOGEN`/`KGB` 중 어느 쪽인지). 확인하면 여기만 고친다.
  LOTTE: null,
  LOGEN: null,
  EPOST: null,
  DAESIN: null,
  ILYANG: null,
  HDEXP: null,
  CVSNET: null,
  CUPOST: null,
  CHUNIL: null,
  KUNYOUNG: null,
};

function lookup<Code extends string>(table: Record<Carrier, Code | null>, code: string): Code | null {
  return new Map<string, Code | null>(Object.entries(table)).get(code) ?? null;
}

export function naverCarrierCode(code: string): DeliveryCompanyCode | null {
  return lookup(NAVER_CARRIER_CODES, code);
}

export function coupangCarrierCode(code: string): CoupangDeliveryCompanyCode | null {
  return lookup(COUPANG_CARRIER_CODES, code);
}

export function marketCarrierCode(adapter: LegacyAdapterChannelType, code: string): string | null {
  switch (adapter) {
    case 'naver_smartstore':
      return naverCarrierCode(code);
    case 'coupang':
      return coupangCarrierCode(code);
  }
}
