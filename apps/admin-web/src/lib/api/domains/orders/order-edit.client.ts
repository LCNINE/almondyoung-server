'use client';

import { ALMONDYOUNG_API_BASE_URL } from '@/const';
import { client } from '../../client';

export interface RecipientAddressInput {
  recipientName: string;
  phone: string;
  postalCode: string;
  roadAddress: string;
  detailAddress: string;
  deliveryNote?: string;
}

export interface RecipientOrderEdit {
  kind: 'recipient';
  recipientSnapshot?: RecipientAddressInput;
  entrancePassword?: string;
}

export interface RecipientEditPreviewRequest {
  salesOrderId: string;
  edit: RecipientOrderEdit;
}

export interface OrderEditEffect {
  text: string;
  tone: 'neutral' | 'gain' | 'loss';
}

export interface RecipientEditPreviewResponse {
  kind: 'recipient';
  allowed: boolean;
  refusal: { code: string; message: string } | null;
  token: string | null;
  effects: OrderEditEffect[];
}

export interface RecipientEditApplyRequest extends RecipientEditPreviewRequest {
  previewToken: string;
  reason: string;
  reasonCode?: string;
  note?: string;
  requestChannel?: string;
  csCaseId?: string;
}

export interface RecipientEditApplyCommand {
  data: RecipientEditApplyRequest;
  idempotencyKey: string;
  fulfillmentOrderId: string | null;
}

export interface RecipientEditApplyResponse {
  kind: 'recipient';
  amendmentId: string;
  relatedAmendmentIds: string[];
  status: string;
  effects: OrderEditEffect[];
}

const BASE = `${ALMONDYOUNG_API_BASE_URL}/order-edits`;

export const orderEditClient = {
  previewRecipient: async (
    data: RecipientEditPreviewRequest
  ): Promise<RecipientEditPreviewResponse> => {
    const response = await client.post(`${BASE}/preview`, data);
    return response.data;
  },

  applyRecipient: async (
    command: RecipientEditApplyCommand
  ): Promise<RecipientEditApplyResponse> => {
    const response = await client.post(BASE, command.data, {
      headers: { 'Idempotency-Key': command.idempotencyKey },
    });
    return response.data;
  },
};
