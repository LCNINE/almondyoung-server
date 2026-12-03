'use client';

import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { PermissionRequirement } from '@/lib/auth/mutation-permission';
import {
  orderEditClient,
  type RecipientEditApplyCommand,
  type RecipientEditPreviewRequest,
} from '@/lib/api/domains/orders/order-edit.client';
import { orderCsKeys } from './order-cs';
import { orderQueryKeys } from './query-keys';

export function usePreviewRecipientOrderEdit() {
  return useMutation({
    mutationFn: (data: RecipientEditPreviewRequest) =>
      orderEditClient.previewRecipient(data),
  });
}
usePreviewRecipientOrderEdit.permission = {
  allOf: [['order.order.edit'], ['fulfillment.shipment.override_recipient']],
} as const satisfies PermissionRequirement;

export function useApplyRecipientOrderEdit() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (command: RecipientEditApplyCommand) =>
      orderEditClient.applyRecipient(command),
    onSuccess: async (_, command) => {
      const orderId = command.data.salesOrderId;
      const fulfillmentOrderId = command.fulfillmentOrderId;

      await Promise.all([
        queryClient.invalidateQueries({ queryKey: orderCsKeys.order(orderId) }),
        queryClient.invalidateQueries({
          queryKey: orderCsKeys.context(orderId),
        }),
        queryClient.invalidateQueries({
          queryKey: orderQueryKeys.orderAmendments(orderId),
        }),
        queryClient.invalidateQueries({
          queryKey: orderQueryKeys.fulfillments,
        }),
        queryClient.invalidateQueries({ queryKey: ['shipments'] }),
        queryClient.invalidateQueries({
          queryKey: orderQueryKeys.outboundPreparation,
        }),
        queryClient.invalidateQueries({
          queryKey: orderQueryKeys.outboundBatches,
        }),
        ...(fulfillmentOrderId
          ? [
              queryClient.invalidateQueries({
                queryKey: orderQueryKeys.fulfillment(fulfillmentOrderId),
              }),
              queryClient.invalidateQueries({
                queryKey:
                  orderQueryKeys.fulfillmentShipments(fulfillmentOrderId),
              }),
            ]
          : []),
      ]);
    },
  });
}
useApplyRecipientOrderEdit.permission = {
  allOf: [['order.order.edit'], ['fulfillment.shipment.override_recipient']],
} as const satisfies PermissionRequirement;
