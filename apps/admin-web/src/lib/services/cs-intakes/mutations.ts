'use client';

import { useMutation } from '@tanstack/react-query';
import { createCsIntake } from '@/features/cs/order-lookup/cs-intake.client';
import type { PermissionRequirement } from '@/lib/auth/mutation-permission';

export const useCreateCsIntake = () =>
  useMutation({ mutationFn: createCsIntake });

useCreateCsIntake.permission = {
  allOf: [['cs.inquiry.write'], ['order.order.read']],
} as const satisfies PermissionRequirement;
