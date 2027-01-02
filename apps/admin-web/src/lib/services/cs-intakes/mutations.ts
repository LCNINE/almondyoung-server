'use client';

import { useMutation, useQueryClient } from '@tanstack/react-query';
import { createCsIntake } from '@/features/cs/order-lookup/cs-intake.client';
import type { PermissionRequirement } from '@/lib/auth/mutation-permission';

export const useCreateCsIntake = () => {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: createCsIntake,
    onSuccess: ({ caseId }) => {
      void queryClient.invalidateQueries({ queryKey: ['cs', 'recent-cases'] });
      void queryClient.invalidateQueries({ queryKey: ['cs', 'case', caseId] });
    },
  });
};

useCreateCsIntake.permission = {
  allOf: [['cs.inquiry.write'], ['order.order.read']],
} as const satisfies PermissionRequirement;
