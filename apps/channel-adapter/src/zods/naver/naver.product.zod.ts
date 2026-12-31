import { z } from 'zod';
import { SaleStatusTypeSchema } from './naver-core.zod';

// 전부 looseObject 다 — 옵션가처럼 우리가 읽지 않는 칸도 남아야 쓰기 전후를 통째로 비교할 수 있다.

const NaverStockOptionSchema = z.looseObject({
  id: z.number().int(),
  usable: z.boolean(),
});
export type NaverStockOption = z.infer<typeof NaverStockOptionSchema>;

const NaverOriginProductSchema = z.looseObject({
  statusType: SaleStatusTypeSchema,
  stockQuantity: z.number().int(),
  detailAttribute: z.looseObject({
    optionInfo: z
      .looseObject({
        optionSimple: z.array(z.unknown()).nullish(),
        optionCustom: z.array(z.unknown()).nullish(),
        optionCombinations: z.array(NaverStockOptionSchema).nullish(),
        optionStandards: z.array(NaverStockOptionSchema).nullish(),
        useStockManagement: z.boolean().nullish(),
      })
      .nullish(),
  }),
});
export type NaverOriginProduct = z.infer<typeof NaverOriginProductSchema>;

export const NaverOriginProductResponseSchema = z.looseObject({
  originProduct: NaverOriginProductSchema,
});

export const NaverProductSearchResponseSchema = z.looseObject({
  contents: z.array(
    z.looseObject({
      channelProducts: z.array(
        z.looseObject({
          originProductNo: z.number().int(),
          channelProductNo: z.number().int(),
        }),
      ),
    }),
  ),
});

/** 상품 재고 변경의 성공 본문 (commerce-api discussions/3373). */
export const NaverProductStockResponseSchema = z.looseObject({
  data: z.literal(true),
});
