import { z } from 'zod';
import type {
  ManualOrderVendor,
  ManualOrderVendorInput,
} from '@/lib/api/domains/orders/order-inputs.client';
import { VENDOR_SITES } from '../vendor-sites';

const FEE_RATE = /^(?:100(?:\.0{1,2})?|\d{1,2}(?:\.\d{1,2})?)?$/;
const URL_START = /^(?:https?:\/\/\S+)?$/i;

const line = (max: number) =>
  z.string().trim().max(max, `${max}자까지 적을 수 있습니다.`);

export const vendorSchema = z.object({
  categoryId: z.string().transform((value) => value || null),
  site: z.enum(
    VENDOR_SITES.map(({ value }) => value),
    '판매처 사이트를 선택해 주세요.'
  ),
  name: line(100).min(1, '판매처명을 입력해 주세요.'),
  code: line(50),
  feeRate: z
    .string()
    .trim()
    .regex(FEE_RATE, '0부터 100까지, 소수 둘째 자리까지 적어 주세요.')
    .transform((value) => Number(value || 0)),
  memo: line(2000),
  loginId: line(100),
  siteUrl: line(500).regex(
    URL_START,
    'http:// 또는 https:// 로 시작해야 합니다.'
  ),
  isActive: z.boolean(),
}) satisfies z.ZodType<ManualOrderVendorInput>;

type VendorValues = z.input<typeof vendorSchema>;

/** 다른 사람이 고친 칸을 옛 값으로 덮지 않게 바꾼 칸만 남긴다 */
export const changedOf = (
  data: ManualOrderVendorInput,
  dirty: Partial<Record<keyof ManualOrderVendorInput, boolean>>
): Partial<ManualOrderVendorInput> =>
  Object.fromEntries(
    Object.entries(data).filter(([key]) => Reflect.get(dirty, key) === true)
  );

/** 처음에는 사이트를 고르지 않은 상태다 */
export type VendorDraft = Omit<VendorValues, 'site'> & {
  site: VendorValues['site'] | null;
};

export const draftOf = (vendor: ManualOrderVendor | null): VendorDraft => ({
  categoryId: vendor?.categoryId ?? '',
  site: vendor?.site ?? null,
  name: vendor?.name ?? '',
  code: vendor?.code ?? '',
  feeRate: String(vendor?.feeRate ?? 0),
  memo: vendor?.memo ?? '',
  loginId: vendor?.loginId ?? '',
  siteUrl: vendor?.siteUrl ?? '',
  isActive: vendor?.isActive ?? true,
});
