import { z } from 'zod';

// 다뷰(clip) 워크플로우가 원장 장바구니에 재료를 담을 때 쓰는 본문.
export const AddLineItemsBody = z.object({
  items: z
    .array(
      z.object({
        variant_id: z.string().min(1),
        quantity: z.number().int().min(1).max(99),
      }),
    )
    .min(1)
    .max(10),
});

export type AddLineItemsBodyType = z.infer<typeof AddLineItemsBody>;
