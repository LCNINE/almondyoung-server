'use client';

import { ALMONDYOUNG_API_BASE_URL } from '@/const';
import { client } from '../../client';

export type OrderStepCountKey = 'matching' | 'outbound-batches';

export const orderStepsClient = {
  remaining: async (step: OrderStepCountKey): Promise<{ count: number }> => {
    const response = await client.get(
      `${ALMONDYOUNG_API_BASE_URL}/order-steps/${step}/remaining`
    );

    return response.data;
  },
};
