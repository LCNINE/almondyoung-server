'use client';

import { createContext, useContext, useEffect } from 'react';
import type { OrderWorkAction } from './order-action-choices';

export type OrderWorkStatus = {
  dirty: boolean;
  pending: boolean;
  busy?: boolean;
};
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
  pending: boolean,
  busy = false
) {
  const report = useContext(OrderWorkStatusContext);

  useEffect(() => {
    report?.(orderId, action, { dirty, pending, busy });
  }, [action, busy, dirty, orderId, pending, report]);
}
