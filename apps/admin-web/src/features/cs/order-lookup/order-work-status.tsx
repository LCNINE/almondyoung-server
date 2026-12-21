'use client';

import { createContext, useContext, useEffect } from 'react';
import type { OrderWorkAction } from './order-action-choices';

export type OrderWorkStatus = { dirty: boolean; pending: boolean };
export type ReportOrderWorkStatus = (
  orderId: string,
  action: OrderWorkAction,
  status: OrderWorkStatus
) => void;

export const OrderWorkStatusContext =
  createContext<ReportOrderWorkStatus | null>(null);

export function useReportOrderWorkStatus(
  orderId: string,
  action: OrderWorkAction,
  dirty: boolean,
  pending: boolean
) {
  const report = useContext(OrderWorkStatusContext);

  useEffect(() => {
    report?.(orderId, action, { dirty, pending });
  }, [action, dirty, orderId, pending, report]);
}
