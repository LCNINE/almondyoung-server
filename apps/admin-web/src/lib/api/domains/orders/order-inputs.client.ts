'use client';

import { ALMONDYOUNG_API_BASE_URL } from '@/const';
import { client } from '../../client';

const VENDORS = `${ALMONDYOUNG_API_BASE_URL}/manual-order-vendors`;
const CATEGORIES = `${ALMONDYOUNG_API_BASE_URL}/manual-order-vendor-categories`;
const INPUTS = `${ALMONDYOUNG_API_BASE_URL}/order-inputs`;
const LOOKUP_CHUNK = 1000;

export const REQUIRED_ORDER_COLUMNS = [
  'orderNo',
  'recipientName',
  'recipientPhone',
  'postalCode',
  'roadAddress',
  'productName',
  'quantity',
] as const;

export const OPTIONAL_ORDER_COLUMNS = [
  'detailAddress',
  'deliveryNote',
  'optionName',
  'amount',
  'buyerName',
  'buyerPhone',
  'orderDate',
] as const;

export type RequiredOrderColumn = (typeof REQUIRED_ORDER_COLUMNS)[number];
export type OrderColumn =
  | RequiredOrderColumn
  | (typeof OPTIONAL_ORDER_COLUMNS)[number];

export interface ManualOrderColumnMapping {
  /** 제목 줄 번호. 제목 줄이 없으면 0 */
  headerRow: number;
  columns: Record<RequiredOrderColumn, string> &
    Partial<Record<OrderColumn, string>>;
}

export type ManualOrderVendorSite =
  | 'smartstore'
  | 'coupang'
  | 'esm'
  | '11st'
  | 'kakao'
  | 'domeggook'
  | 'cafe24'
  | 'godo'
  | 'phone'
  | 'etc';

export interface ManualOrderVendor {
  id: string;
  name: string;
  /** 미분류는 null */
  categoryId: string | null;
  site: ManualOrderVendorSite;
  siteUrl: string;
  code: string;
  feeRate: number;
  loginId: string;
  memo: string;
  columnMapping: ManualOrderColumnMapping | null;
  sortOrder: number;
  isActive: boolean;
}

export type ManualOrderVendorInput = Omit<
  ManualOrderVendor,
  'id' | 'columnMapping' | 'sortOrder'
>;

export interface ProductSource {
  sourceName: string;
  sourceOption: string;
}

export type ProductMatch = ProductSource & { variantId: string | null };

export interface OrderInputBatch {
  id: string;
  vendorId: string;
}

export interface ManualOrderVendorCategory {
  id: string;
  name: string;
  vendorCount: number;
}

export interface OrderInputCount {
  orderCount: number;
  amount: number;
}

export type CollectedChannel = 'medusa' | 'naver' | 'coupang';

export interface OrderInputSummary {
  date: string;
  channels: (OrderInputCount & { channel: CollectedChannel })[];
  vendors: (OrderInputCount & {
    vendorId: string;
    name: string;
    isActive: boolean;
  })[];
  unassigned: OrderInputCount;
  total: OrderInputCount;
}

export interface OrderInputRound extends OrderInputCount {
  round: number;
  kind: 'excel' | 'channel' | 'direct';
  at: string;
  channel: string;
  vendorId: string | null;
  vendorName: string | null;
  batchId: string | null;
  fileName: string | null;
  totalCount: number | null;
  createdBy: string | null;
}

const vendorUrl = (id: string) => `${VENDORS}/${encodeURIComponent(id)}`;

const chunks = <T>(items: T[]): T[][] =>
  Array.from({ length: Math.ceil(items.length / LOOKUP_CHUNK) }, (_, i) =>
    items.slice(i * LOOKUP_CHUNK, (i + 1) * LOOKUP_CHUNK)
  );

const categoryUrl = (id: string) => `${CATEGORIES}/${encodeURIComponent(id)}`;

export const manualOrderVendorCategoriesClient = {
  list: async (): Promise<ManualOrderVendorCategory[]> => {
    const response = await client.get<{ data: ManualOrderVendorCategory[] }>(
      CATEGORIES
    );

    return response.data.data;
  },

  create: async (name: string): Promise<void> => {
    await client.post(CATEGORIES, { name });
  },

  rename: async (id: string, name: string): Promise<void> => {
    await client.patch(categoryUrl(id), { name });
  },

  remove: async (id: string): Promise<void> => {
    await client.delete(categoryUrl(id));
  },
};

export const manualOrderVendorsClient = {
  list: async (): Promise<ManualOrderVendor[]> => {
    const response = await client.get<{ data: ManualOrderVendor[] }>(VENDORS);

    return response.data.data;
  },

  create: async (data: ManualOrderVendorInput): Promise<ManualOrderVendor> => {
    const response = await client.post<ManualOrderVendor>(VENDORS, data);

    return response.data;
  },

  update: async (
    id: string,
    data: Partial<ManualOrderVendorInput>
  ): Promise<ManualOrderVendor> => {
    const response = await client.patch<ManualOrderVendor>(vendorUrl(id), data);

    return response.data;
  },

  saveColumnMapping: async (
    id: string,
    data: ManualOrderColumnMapping
  ): Promise<ManualOrderVendor> => {
    const response = await client.put<ManualOrderVendor>(
      `${vendorUrl(id)}/column-mapping`,
      data
    );

    return response.data;
  },

  lookupMatches: async (
    id: string,
    items: ProductSource[]
  ): Promise<ProductMatch[]> => {
    const found: ProductMatch[] = [];

    for (const part of chunks(items)) {
      const response = await client.post<{ data: ProductMatch[] }>(
        `${vendorUrl(id)}/product-matches/lookup`,
        { items: part }
      );

      found.push(...response.data.data);
    }

    return found;
  },

  lookupOrderNos: async (id: string, orderNos: string[]): Promise<string[]> => {
    const found: string[] = [];

    for (const part of chunks(orderNos)) {
      const response = await client.post<{ data: string[] }>(
        `${vendorUrl(id)}/order-nos/lookup`,
        { orderNos: part }
      );

      found.push(...response.data.data);
    }

    return found;
  },

  upsertMatches: async (
    id: string,
    items: (ProductSource & { variantId: string })[]
  ): Promise<void> => {
    for (const part of chunks(items)) {
      await client.put(`${vendorUrl(id)}/product-matches`, { items: part });
    }
  },
};

export const orderInputsClient = {
  createBatch: async (data: {
    vendorId: string;
    fileName: string;
    totalCount: number;
  }): Promise<OrderInputBatch> => {
    const response = await client.post<OrderInputBatch>(
      `${INPUTS}/batches`,
      data
    );

    return response.data;
  },

  rounds: async (date: string): Promise<OrderInputRound[]> => {
    const response = await client.get<{ rounds: OrderInputRound[] }>(
      `${INPUTS}/rounds`,
      { params: { date } }
    );

    return response.data.rounds;
  },

  summary: async (date: string): Promise<OrderInputSummary> => {
    const response = await client.get<OrderInputSummary>(`${INPUTS}/summary`, {
      params: { date },
    });

    return response.data;
  },
};
