'use client';

import { useMutation, useQueryClient } from '@tanstack/react-query';
import { supplierDeliveryClient } from '@/lib/api/domains/orders/supplier-delivery.client';
import type { PermissionRequirement } from '@/lib/auth/mutation-permission';
import { orderQueryKeys } from './query-keys';

export const useConfirmSupplierDelivery = () => {
  const queryClient = useQueryClient();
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
    onSuccess: (_result, input) =>
      Promise.all([
        queryClient.invalidateQueries({
          queryKey: orderQueryKeys.shipment(input.shipmentId),
        }),
        queryClient.invalidateQueries({
          queryKey: orderQueryKeys.fulfillments,
        }),
      ]),
  });
};
useConfirmSupplierDelivery.permission = [
  'fulfillment.supplier.delivery_confirm',
] as const satisfies PermissionRequirement;
