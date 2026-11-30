'use client';

import { ALMONDYOUNG_API_BASE_URL } from '@/const';
import { client } from '../../client';
import type { SalesChannelSite } from '../sales-channel/vocabulary';

export const DELIVERY_MESSAGE_STAGES = [
  'all',
  'before_waybill',
  'after_waybill',
] as const;
export type DeliveryMessageStage = (typeof DELIVERY_MESSAGE_STAGES)[number];

export const DELIVERY_MESSAGE_KEYWORD_TYPES = [
  'all',
  'orderNo',
  'recipient',
] as const;
export type DeliveryMessageKeywordType =
  (typeof DELIVERY_MESSAGE_KEYWORD_TYPES)[number];

export interface DeliveryMessageQuery {
  from: string;
  to: string;
  salesChannel?: SalesChannelSite;
  stage: DeliveryMessageStage;
  highlightedOnly: boolean;
  keywordType?: DeliveryMessageKeywordType;
  keyword?: string;
  limit: number;
  offset: number;
}

export interface DeliveryMessageItem {
  salesOrderId: string;
  orderNo: string;
  salesChannel: SalesChannelSite;
  orderDate: string;
  customerName: string | null;
  recipientName: string | null;
  firstProductName: string | null;
  productCount: number;
  totalQty: number;
  note: string;
  entranceHidden: boolean;
}

export interface DeliveryMessagePage {
  total: number;
  highlightedTotal: number;
  matchedTotal: number;
  highlightPhrases: string[];
  items: DeliveryMessageItem[];
}

export interface HighlightPhrase {
  id: string;
  phrase: string;
}

const PHRASES_URL = `${ALMONDYOUNG_API_BASE_URL}/delivery-messages/highlight-phrases`;

export const deliveryMessagesClient = {
  list: async (query: DeliveryMessageQuery): Promise<DeliveryMessagePage> => {
    const res = await client.get(
      `${ALMONDYOUNG_API_BASE_URL}/delivery-messages`,
      { params: query }
    );

    return res.data;
  },

  listPhrases: async (): Promise<HighlightPhrase[]> => {
    const res = await client.get(PHRASES_URL);

    return res.data;
  },

  addPhrase: async (phrase: string): Promise<HighlightPhrase> => {
    const res = await client.post(PHRASES_URL, { phrase });

    return res.data;
  },

  removePhrase: async (id: string): Promise<void> => {
    await client.delete(`${PHRASES_URL}/${id}`);
  },
};
