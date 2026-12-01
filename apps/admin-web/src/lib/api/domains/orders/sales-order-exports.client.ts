'use client';

import { ALMONDYOUNG_API_BASE_URL } from '@/const';
import { parsePiiHeaders, type PiiMeta } from '@/lib/pii/pii-notices';
import type { SalesOrdersQuery } from '@/lib/types/dto/orders';
import { client } from '../../client';

const BASE = `${ALMONDYOUNG_API_BASE_URL}/sales-order-exports`;

export type SalesOrderExportFilter = Omit<SalesOrdersQuery, 'limit' | 'offset'>;

export type CreateSalesOrderExport =
  | {
      scope: 'selected';
      salesOrderIds: string[];
      salesOrderLineIds: string[];
    }
  | { scope: 'filter'; filter: SalesOrderExportFilter };

export interface SalesOrderExportJob {
  id: string;
  scope: 'filter' | 'selected';
  orderCount: number;
  status: 'ready' | 'downloaded';
  createdAt: string;
  downloadedAt: string | null;
}

export interface SalesOrderExportRow {
  salesOrderId: string;
  salesOrderLineId: string;
  orderDate: string;
  salesChannel: string;
  orderNo: string;
  channelOrderId: string;
  displayOrderNo: string | null;
  status: string;
  shipmentPhase: string;
  customerName: string | null;
  recipientName: string | null;
  phone: string | null;
  postalCode: string | null;
  roadAddress: string | null;
  detailAddress: string | null;
  deliveryNote: string | null;
  productName: string;
  variantId: string;
  quantity: number;
  unitPrice: number | null;
  totalPrice: number | null;
  orderTotalAmount: number | null;
  shippingFee: number | null;
  memo: string | null;
  trackingNos: string;
  carrier: string;
}

export interface SalesOrderExportPage {
  page: number;
  totalPages: number;
  rows: SalesOrderExportRow[];
}

export const salesOrderExportsClient = {
  create: async (
    body: CreateSalesOrderExport
  ): Promise<{ id: string; orderCount: number; pageSize: number }> => {
    const response = await client.post(BASE, body);

    return response.data;
  },

  list: async (): Promise<SalesOrderExportJob[]> => {
    const response = await client.get<{ data: SalesOrderExportJob[] }>(BASE);

    return response.data.data;
  },

  rows: async (
    id: string,
    page: number,
    reason: string
  ): Promise<{ data: SalesOrderExportPage; pii: PiiMeta | null }> => {
    const response = await client.get<SalesOrderExportPage>(
      `${BASE}/${encodeURIComponent(id)}/rows`,
      {
        params: { page },
        headers: { 'x-pii-export-reason': encodeURIComponent(reason) },
      }
    );
    const pii = parsePiiHeaders((name) => {
      const value: unknown = response.headers[name];

      return typeof value === 'string' ? value : undefined;
    });

    return { data: response.data, pii };
  },

  markDownloaded: async (id: string): Promise<void> => {
    await client.post(`${BASE}/${encodeURIComponent(id)}/downloaded`);
  },
};
