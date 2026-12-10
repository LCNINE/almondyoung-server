import { Injectable } from '@nestjs/common';
import { toSeoulDateOnly } from '../../shared/date.util';
import { CustomerRosterClient, type RosterEntry } from './clients/customer-roster.client';
import {
  computeCustomerPurchaseMetrics,
  summarizeCustomerPurchases,
  type CustomerPurchaseMetrics,
  type CustomerPurchaseSummary,
} from './domain/customer-purchase-metrics';
import { CustomerPurchaseReader } from './read-model/customer-purchase.reader';

export const CUSTOMER_PURCHASE_SORT_KEYS = [
  'netAmount',
  'grossAmount',
  'refundedAmount',
  'orderCount',
  'averageOrderValue',
  'lastPurchaseOn',
  'firstPurchaseOn',
  'daysSinceLastPurchase',
  'averageRepurchaseCycleDays',
] as const;
export type CustomerPurchaseSortKey = (typeof CUSTOMER_PURCHASE_SORT_KEYS)[number];

export interface CustomerPurchaseFilter {
  sort: CustomerPurchaseSortKey;
  order: 'asc' | 'desc';
  q?: string;
  minNet?: number;
  maxNet?: number;
  minOrders?: number;
  repeat?: boolean;
  minDaysSince?: number;
  maxDaysSince?: number;
  marketingOnly?: boolean;
}

export interface CustomerPurchaseListQuery extends CustomerPurchaseFilter {
  page: number;
  limit: number;
}

/** 이름으로 찾기는 이름 원문을 볼 수 있는 사람만 — 가려진 이름을 검색 결과로 알아내지 못하게. */
export interface CustomerPurchaseViewer {
  canSearchName: boolean;
}

export type CustomerPurchaseRow = RosterEntry & CustomerPurchaseMetrics;

export interface CustomerPurchasePage {
  data: CustomerPurchaseRow[];
  total: number;
  page: number;
  limit: number;
}

function compareValues(a: number | string | null, b: number | string | null, order: 'asc' | 'desc'): number {
  // 값이 없는 고객(재구매 주기가 없는 단골 아님)은 어느 방향이든 맨 뒤로.
  if (a === null || b === null) return a === b ? 0 : a === null ? 1 : -1;
  const diff = typeof a === 'number' && typeof b === 'number' ? a - b : String(a).localeCompare(String(b));
  return order === 'asc' ? diff : -diff;
}

function within(value: number, min?: number, max?: number): boolean {
  return (min === undefined || value >= min) && (max === undefined || value <= max);
}

@Injectable()
export class CustomerPurchaseListManager {
  constructor(
    private readonly reader: CustomerPurchaseReader,
    private readonly rosterClient: CustomerRosterClient,
  ) {}

  async list(query: CustomerPurchaseListQuery, viewer: CustomerPurchaseViewer): Promise<CustomerPurchasePage> {
    const rows = await this.matchingRows(query, viewer);
    const start = (query.page - 1) * query.limit;
    return { data: rows.slice(start, start + query.limit), total: rows.length, page: query.page, limit: query.limit };
  }

  exportRows(filter: CustomerPurchaseFilter, viewer: CustomerPurchaseViewer): Promise<CustomerPurchaseRow[]> {
    return this.matchingRows(filter, viewer);
  }

  async detail(userId: string): Promise<CustomerPurchaseMetrics | null> {
    const rows = await this.reader.loadOrderRowsFor(userId);
    return computeCustomerPurchaseMetrics(rows, toSeoulDateOnly(new Date())).get(userId) ?? null;
  }

  async summary(): Promise<CustomerPurchaseSummary> {
    const rows = await this.reader.loadOrderRows();
    return summarizeCustomerPurchases(computeCustomerPurchaseMetrics(rows, toSeoulDateOnly(new Date())).values());
  }

  private async matchingRows(filter: CustomerPurchaseFilter, viewer: CustomerPurchaseViewer): Promise<CustomerPurchaseRow[]> {
    const [roster, orderRows] = await Promise.all([this.rosterClient.fetchRoster(), this.reader.loadOrderRows()]);
    const metrics = computeCustomerPurchaseMetrics(orderRows, toSeoulDateOnly(new Date()));
    const needle = filter.q?.trim().toLowerCase() ?? '';

    const rows: CustomerPurchaseRow[] = [];
    for (const entry of roster) {
      const m = metrics.get(entry.userId);
      if (!m) continue;
      if (filter.marketingOnly && !entry.marketingConsent) continue;
      if (!within(m.netAmount, filter.minNet, filter.maxNet)) continue;
      if (filter.minOrders !== undefined && m.orderCount < filter.minOrders) continue;
      if (filter.repeat !== undefined && m.isRepeatCustomer !== filter.repeat) continue;
      if (!within(m.daysSinceLastPurchase, filter.minDaysSince, filter.maxDaysSince)) continue;
      if (needle) {
        const byLogin = entry.loginId.toLowerCase().includes(needle);
        const byName = viewer.canSearchName && entry.username.toLowerCase().includes(needle);
        if (!byLogin && !byName) continue;
      }
      rows.push({ ...entry, ...m });
    }

    return rows.sort(
      (a, b) => compareValues(a[filter.sort], b[filter.sort], filter.order) || a.userId.localeCompare(b.userId),
    );
  }
}
