'use client';

import { ALMONDYOUNG_API_BASE_URL } from '@/const';
import { client } from '../../client';

export interface OrderStepRemaining {
  matching: number;
  outboundBatches: number;
}

export const orderStepsClient = {
  remaining: async (): Promise<OrderStepRemaining> => {
    const response = await client.get(
      `${ALMONDYOUNG_API_BASE_URL}/order-steps/remaining`
    );

    return response.data;
  },
};
