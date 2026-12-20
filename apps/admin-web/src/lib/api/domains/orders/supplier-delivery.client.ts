'use client';

import { ALMONDYOUNG_API_BASE_URL } from '@/const';
import { client } from '../../client';

export interface SupplierDeliveryConfirmationResult {
  shipmentId: string;
  dispatchAttemptId: string;
  confirmationId: string;
  confirmedAt: string;
  evidenceSource: 'manual';
  result: 'confirmed' | 'already_confirmed';
}

export const supplierDeliveryClient = {
  confirm: async (
    shipmentId: string,
    evidence: string,
    idempotencyKey: string
  ) => {
    const response = await client.post<SupplierDeliveryConfirmationResult>(
      `${ALMONDYOUNG_API_BASE_URL}/supplier-shipments/${encodeURIComponent(shipmentId)}/delivery-confirmations`,
      { evidence },
      { headers: { 'Idempotency-Key': idempotencyKey } }
    );
    return response.data;
  },
};
