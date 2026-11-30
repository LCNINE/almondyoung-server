'use client';

import { ALMONDYOUNG_API_BASE_URL } from '@/const';
import { client } from '../../client';
import type {
  ReservationDto,
  ReservationSummaryDto,
  ReconcileReservationsResponseDto,
  ReservationTargetType,
  ReservationOrderCandidatesResponseDto,
  FulfillmentOrderReservationsResponseDto,
} from '../../../types/dto/inventory';

export const reservationsClient = {
  getOrderCandidates: async (params: {
    orderNo: string;
    limit: number;
    offset: number;
  }): Promise<ReservationOrderCandidatesResponseDto> => {
    const query = new URLSearchParams({
      orderNo: params.orderNo,
      limit: String(params.limit),
      offset: String(params.offset),
    });
    const response = await client.get(
      `${ALMONDYOUNG_API_BASE_URL}/inventory/reservations/order-candidates?${query}`
    );
    return response.data;
  },

  getReservationsByFulfillmentOrder: async (
    foId: string,
    params: { limit: number; offset: number }
  ): Promise<FulfillmentOrderReservationsResponseDto> => {
    const query = new URLSearchParams({
      limit: String(params.limit),
      offset: String(params.offset),
    });
    const response = await client.get(
      `${ALMONDYOUNG_API_BASE_URL}/inventory/reservations/by-fulfillment-order/${encodeURIComponent(foId)}?${query}`
    );
    return response.data;
  },

  getReservationsByTarget: async (
    targetType: ReservationTargetType,
    targetId: string
  ): Promise<ReservationDto[]> => {
    const response = await client.get(
      `${ALMONDYOUNG_API_BASE_URL}/inventory/reservations/by-target?targetType=${encodeURIComponent(targetType)}&targetId=${encodeURIComponent(targetId)}`
    );
    return response.data;
  },

  getReservationsBySku: async (
    skuId: string,
    warehouseId?: string
  ): Promise<ReservationDto[]> => {
    const url = warehouseId
      ? `${ALMONDYOUNG_API_BASE_URL}/inventory/reservations/by-sku/${encodeURIComponent(skuId)}?warehouseId=${encodeURIComponent(warehouseId)}`
      : `${ALMONDYOUNG_API_BASE_URL}/inventory/reservations/by-sku/${encodeURIComponent(skuId)}`;
    const response = await client.get(url);
    return response.data;
  },

  getReservationSummary: async (
    warehouseId: string
  ): Promise<ReservationSummaryDto[]> => {
    const response = await client.get(
      `${ALMONDYOUNG_API_BASE_URL}/inventory/reservations/summary/${encodeURIComponent(warehouseId)}`
    );
    return response.data;
  },

  reconcileReservations:
    async (): Promise<ReconcileReservationsResponseDto> => {
      const response = await client.post(
        `${ALMONDYOUNG_API_BASE_URL}/inventory/reservations/reconcile`
      );
      return response.data;
    },
};
