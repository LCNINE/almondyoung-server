'use client';

import { walletApi } from '@/lib/api/domains/wallet';
import type { RefundKind } from '@/lib/api/domains/wallet/refund-kind';
import { salesOrders } from '@/lib/api/domains/orders';
import type { RefundWait } from '@/lib/api/domains/orders/refund-wait.shape';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { walletQueryKeys } from './query-keys';
import type {
  CashReceiptAttentionItem,
  CreateFeeRatePayload,
  CreateRegionPayload,
  PutRegionMethodItem,
  RefundDto,
  UpdateCatalogPayload,
  UpdateRegionPayload,
} from '@/lib/types/dto/wallet';
import type { PermissionRequirement } from '@/lib/auth/mutation-permission';

export const useCaptureIntent = (intentId: string) => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => walletApi.captureIntent(intentId),
    onSuccess: () => {
      queryClient.invalidateQueries({
        queryKey: walletQueryKeys.intentDetail(intentId),
      });
      queryClient.invalidateQueries({
        queryKey: walletQueryKeys.stateTransitions(intentId),
      });
      queryClient.invalidateQueries({ queryKey: walletQueryKeys.intents() });
    },
  });
};
useCaptureIntent.permission = ['payment.payment.write'] as const satisfies PermissionRequirement;

export const useCancelIntent = (intentId: string) => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => walletApi.cancelIntent(intentId),
    onSuccess: () => {
      queryClient.invalidateQueries({
        queryKey: walletQueryKeys.intentDetail(intentId),
      });
      queryClient.invalidateQueries({
        queryKey: walletQueryKeys.stateTransitions(intentId),
      });
      queryClient.invalidateQueries({ queryKey: walletQueryKeys.intents() });
    },
  });
};
useCancelIntent.permission = ['payment.payment.write'] as const satisfies PermissionRequirement;

export const useRefundIntent = (intentId: string) => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (dto: {
      chargeId: string;
      amount: number;
      kind?: RefundKind;
      reasonMessage?: string;
      refundReceiveAccount?: { bank: string; accountNumber: string; holderName: string };
    }) => walletApi.refundIntent(intentId, dto),
    onSuccess: () => {
      queryClient.invalidateQueries({
        queryKey: walletQueryKeys.intentDetail(intentId),
      });
      queryClient.invalidateQueries({
        queryKey: walletQueryKeys.stateTransitions(intentId),
      });
      queryClient.invalidateQueries({ queryKey: walletQueryKeys.intents() });
      queryClient.invalidateQueries({ queryKey: walletQueryKeys.refunds() });
    },
  });
};
useRefundIntent.permission = ['payment.refund.execute'] as const satisfies PermissionRequirement;

const useRefundWaitMutation = (
  intentId: string,
  mutationFn: (intentId: string) => Promise<RefundWait | null>
) => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => mutationFn(intentId),
    onSuccess: (wait) =>
      queryClient.setQueryData(walletQueryKeys.refundWait(intentId), wait),
  });
};

/** 전액 환불을 보내기 전에 출고를 멈춘다 */
export const useStartRefundWait = (intentId: string) =>
  useRefundWaitMutation(intentId, salesOrders.startRefundWait);
useStartRefundWait.permission = ['order.order.cancel'] as const satisfies PermissionRequirement;

/** 환불이 끝났는지 지금 확인해 주문 취소까지 잇는다 */
export const useCheckRefundWait = (intentId: string) =>
  useRefundWaitMutation(intentId, salesOrders.checkRefundWait);
useCheckRefundWait.permission = ['order.order.cancel'] as const satisfies PermissionRequirement;

/** 환불하지 않기로 하고 출고 보류를 푼다 */
export const useReleaseRefundWait = (intentId: string) =>
  useRefundWaitMutation(intentId, salesOrders.releaseRefundWait);
useReleaseRefundWait.permission = ['order.order.cancel'] as const satisfies PermissionRequirement;

export const useApproveRefundRequest = () => {
  const queryClient = useQueryClient();
  return useMutation({
    // 0) 인쇄 상품 확인 → 1) Wallet 환불 실행 → 2) 성공 시 core 주문 취소(재환불 없음).
    // 인쇄 상품이 있으면 0) 이 실패해 환불하지 않는다(부분 취소로 처리). 환불 뒤의 core 취소 실패는 결과로만 보고한다.
    mutationFn: async (vars: { id: string; intentId: string; amount?: number; adminNote?: string }) => {
      await salesOrders.printGateByIntent(vars.intentId);
      await walletApi.approveRefundRequest(vars.id, vars.adminNote);
      const cancel = await salesOrders
        .cancelSalesOrderByIntent(vars.intentId, { amount: vars.amount })
        .catch((error: unknown) => ({ error: error instanceof Error ? error.message : '주문 취소 호출 실패' }));
      return { cancel };
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: walletQueryKeys.refundRequests() });
      queryClient.invalidateQueries({ queryKey: walletQueryKeys.refunds() });
      queryClient.invalidateQueries({ queryKey: walletQueryKeys.intents() });
    },
  });
};
useApproveRefundRequest.permission = { allOf: [['payment.refund.execute'], ['order.order.cancel']] } as const satisfies PermissionRequirement;

export const useRejectRefundRequest = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (vars: { id: string; adminNote?: string }) => walletApi.rejectRefundRequest(vars.id, vars.adminNote),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: walletQueryKeys.refundRequests() });
    },
  });
};
useRejectRefundRequest.permission = ['payment.refund.execute'] as const satisfies PermissionRequirement;

export const useRetryCashReceipt = () => {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (item: Pick<CashReceiptAttentionItem, 'source' | 'receiptId' | 'providerReceiptId'>) => {
      if (item.source === 'AUDIT' || !item.receiptId) {
        const result = await walletApi.retryCashReceiptAudit(item.providerReceiptId);

        return { outcome: result.resolved ? 'done' : 'not-resolved' } as const;
      }

      const result = await walletApi.retryCashReceipt(item.receiptId);

      if (result.status === 'PENDING') return { outcome: 'pending' } as const;

      return { outcome: result.attentionReason === null ? 'done' : 'not-resolved' } as const;
    },
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: walletQueryKeys.cashReceiptAttention() });
    },
  });
};
useRetryCashReceipt.permission = ['payment.payment.write'] as const satisfies PermissionRequirement;

export const useConfirmBankTransfer = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({
      id,
      depositorNote,
    }: {
      id: string;
      depositorNote?: string;
    }) => walletApi.confirmBankTransfer(id, depositorNote),
    onSuccess: () => {
      queryClient.invalidateQueries({
        queryKey: walletQueryKeys.bankTransfers(),
      });
      queryClient.invalidateQueries({ queryKey: walletQueryKeys.intents() });
    },
  });
};
useConfirmBankTransfer.permission = ['payment.deposit.confirm'] as const satisfies PermissionRequirement;

export const useEarnPoints = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({
      userId,
      amount,
      reasonCode,
      expiresAt,
    }: {
      userId: string;
      amount: number;
      reasonCode?: string;
      expiresAt?: string;
    }) => walletApi.earnPoints(userId, amount, reasonCode, expiresAt),
    onSuccess: (_data, variables) => {
      queryClient.invalidateQueries({
        queryKey: walletQueryKeys.pointsBalance(variables.userId),
      });
      queryClient.invalidateQueries({ queryKey: walletQueryKeys.points() });
    },
  });
};
useEarnPoints.permission = ['payment.point.adjust'] as const satisfies PermissionRequirement;

export const useBatchEarnPoints = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({
      userIds,
      amount,
      reasonCode,
      expiresAt,
    }: {
      userIds: string[];
      amount: number;
      reasonCode?: string;
      expiresAt?: string;
    }) => walletApi.batchEarnPoints(userIds, amount, reasonCode, expiresAt),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: walletQueryKeys.points() });
    },
  });
};
useBatchEarnPoints.permission = ['payment.point.adjust'] as const satisfies PermissionRequirement;

export const useDeductPoints = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({
      userId,
      amount,
      reasonCode,
    }: {
      userId: string;
      amount: number;
      reasonCode?: string;
    }) => walletApi.deductPoints(userId, amount, reasonCode),
    onSuccess: (_data, variables) => {
      queryClient.invalidateQueries({
        queryKey: walletQueryKeys.pointsBalance(variables.userId),
      });
      queryClient.invalidateQueries({ queryKey: walletQueryKeys.points() });
    },
  });
};
useDeductPoints.permission = ['payment.point.adjust'] as const satisfies PermissionRequirement;

export const useProcessExpiredPoints = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => walletApi.processExpiredPoints(),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: walletQueryKeys.points() });
    },
  });
};
useProcessExpiredPoints.permission = ['payment.point.adjust'] as const satisfies PermissionRequirement;

export const useCancelEarnPoints = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({
      userId,
      earnEventId,
      amount,
      reasonCode,
    }: {
      userId: string;
      earnEventId: string;
      amount?: number;
      reasonCode?: string;
    }) => walletApi.cancelEarnPoints(userId, earnEventId, amount, reasonCode),
    onSuccess: (_data, variables) => {
      queryClient.invalidateQueries({
        queryKey: walletQueryKeys.pointsBalance(variables.userId),
      });
      queryClient.invalidateQueries({ queryKey: walletQueryKeys.points() });
    },
  });
};
useCancelEarnPoints.permission = ['payment.point.adjust'] as const satisfies PermissionRequirement;

// ── Payment method catalog & regions ─────────────────────────────────────────

export const useUpdatePaymentMethodCatalog = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({
      code,
      payload,
    }: {
      code: string;
      payload: UpdateCatalogPayload;
    }) => walletApi.updatePaymentMethodCatalog(code, payload),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: walletQueryKeys.catalog() });
      // 글로벌 토글은 모든 리전 매트릭스의 available 에 영향
      queryClient.invalidateQueries({ queryKey: walletQueryKeys.regions() });
    },
  });
};
useUpdatePaymentMethodCatalog.permission = ['payment.method.write'] as const satisfies PermissionRequirement;

export const useCreateRegion = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (payload: CreateRegionPayload) =>
      walletApi.createRegion(payload),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: walletQueryKeys.regions() });
    },
  });
};
useCreateRegion.permission = ['system.region.write'] as const satisfies PermissionRequirement;

export const useUpdateRegion = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({
      code,
      payload,
    }: {
      code: string;
      payload: UpdateRegionPayload;
    }) => walletApi.updateRegion(code, payload),
    onSuccess: (_data, variables) => {
      queryClient.invalidateQueries({ queryKey: walletQueryKeys.regions() });
      queryClient.invalidateQueries({
        queryKey: walletQueryKeys.regionMethods(variables.code),
      });
    },
  });
};
useUpdateRegion.permission = ['system.region.write'] as const satisfies PermissionRequirement;

export const usePutRegionPaymentMethods = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({
      code,
      items,
    }: {
      code: string;
      items: PutRegionMethodItem[];
    }) => walletApi.putRegionPaymentMethods(code, items),
    onSuccess: (_data, variables) => {
      queryClient.invalidateQueries({
        queryKey: walletQueryKeys.regionMethods(variables.code),
      });
      queryClient.invalidateQueries({ queryKey: walletQueryKeys.regions() });
    },
  });
};
usePutRegionPaymentMethods.permission = ['payment.method.write'] as const satisfies PermissionRequirement;

// ── 통계 — 수수료율 설정 ─────────────────────────────────────────────────────

export const useCreateFeeRate = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (payload: CreateFeeRatePayload) => walletApi.createFeeRate(payload),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: walletQueryKeys.statistics() });
    },
  });
};
useCreateFeeRate.permission = ['analytics.setting.write'] as const satisfies PermissionRequirement;

export const useDeleteFeeRate = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => walletApi.deleteFeeRate(id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: walletQueryKeys.statistics() });
    },
  });
};
useDeleteFeeRate.permission = ['analytics.setting.write'] as const satisfies PermissionRequirement;

/** 수동 환불 [완료 처리] — 무통장·수동 실행(MANUAL) 송금 대기 PENDING → SUCCEEDED */
export const useConfirmRefund = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ refundId }: { refundId: string; intentId: string }) => walletApi.confirmRefund(refundId),
    onSuccess: (_data, { intentId }) => {
      queryClient.invalidateQueries({ queryKey: walletQueryKeys.intentDetail(intentId) });
      queryClient.invalidateQueries({ queryKey: walletQueryKeys.stateTransitions(intentId) });
      queryClient.invalidateQueries({ queryKey: walletQueryKeys.refunds() });
    },
  });
};
useConfirmRefund.permission = ['payment.refund.execute'] as const satisfies PermissionRequirement;

export const useExecuteBankRefund = () => {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({
      refundId,
      account,
    }: {
      refundId: string;
      intentId: string;
      account: NonNullable<RefundDto['refundReceiveAccount']>;
    }) => walletApi.executeBankRefund(refundId, account),
    onSettled: (_data, _error, { intentId }) => {
      queryClient.invalidateQueries({
        queryKey: walletQueryKeys.intentDetail(intentId),
      });
      queryClient.invalidateQueries({
        queryKey: walletQueryKeys.stateTransitions(intentId),
      });
      queryClient.invalidateQueries({ queryKey: walletQueryKeys.refunds() });
    },
  });
};
useExecuteBankRefund.permission = {
  allOf: [['payment.refund.execute'], ['customer.pii.read']],
} as const satisfies PermissionRequirement;

/** 환불 종류 고치기. 응답의 manualConfirmable 은 항상 false 라 캐시를 덮지 않고 다시 읽는다 */
export const useChangeRefundKind = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ refundId, kind }: { refundId: string; intentId: string; kind: RefundKind | null }) =>
      walletApi.changeRefundKind(refundId, kind),
    onSuccess: (_data, { intentId }) => {
      queryClient.invalidateQueries({ queryKey: walletQueryKeys.refunds() });
      queryClient.invalidateQueries({ queryKey: walletQueryKeys.intentDetail(intentId) });
      queryClient.invalidateQueries({ queryKey: walletQueryKeys.stateTransitions(intentId) });
    },
  });
};
useChangeRefundKind.permission = ['payment.refund.execute'] as const satisfies PermissionRequirement;
