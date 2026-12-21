'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { supplierDeliveryClient } from '@/lib/api/domains/orders/supplier-delivery.client';
import { parseServerError } from '@/lib/api/server-error';
import type { PermissionRequirement } from '@/lib/auth/mutation-permission';
import { orderQueryKeys } from './query-keys';

export const useSupplierDeliveryRecord = (
  shipmentId: string,
  enabled: boolean
) =>
  useQuery({
    queryKey: orderQueryKeys.supplierDeliveryRecord(shipmentId),
    queryFn: () => supplierDeliveryClient.getRecord(shipmentId),
    enabled,
    refetchOnWindowFocus: true,
  });

export const useConfirmSupplierDelivery = () => {
  const queryClient = useQueryClient();
  const invalidateShipment = (shipmentId: string) =>
    Promise.all([
      queryClient.invalidateQueries({
        queryKey: orderQueryKeys.shipment(shipmentId),
      }),
      queryClient.invalidateQueries({
        queryKey: orderQueryKeys.fulfillments,
      }),
    ]);

  return useMutation({
    mutationFn: (input: {
      shipmentId: string;
      evidence: string;
      idempotencyKey: string;
    }) =>
      supplierDeliveryClient.confirm(
        input.shipmentId,
        input.evidence,
        input.idempotencyKey
      ),
    onSuccess: (_result, input) => invalidateShipment(input.shipmentId),
    onError: (error, input) => {
      const status = parseServerError(error).status;
      if (status !== null && status >= 400 && status < 500) {
        return invalidateShipment(input.shipmentId);
      }
    },
  });
};
useConfirmSupplierDelivery.permission = [
  'fulfillment.supplier.delivery_confirm',
] as const satisfies PermissionRequirement;
