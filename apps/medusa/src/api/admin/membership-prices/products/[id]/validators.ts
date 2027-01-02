import { z } from 'zod';

const membershipPrice = z.object({
  variant_id: z.string().min(1),
  amount: z.number().nonnegative().finite(),
});

export const AdminMembershipPriceSync = z.object({
  price_list_id: z.string().min(1),
  prices: z
    .array(membershipPrice)
    .refine((prices) => new Set(prices.map((p) => p.variant_id)).size === prices.length, '같은 옵션이 두 번 있습니다.'),
});

export type AdminMembershipPriceSyncType = z.infer<typeof AdminMembershipPriceSync>;
