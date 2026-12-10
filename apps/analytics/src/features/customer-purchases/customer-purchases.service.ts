import { Injectable } from '@nestjs/common';
import {
  CustomerPurchaseListManager,
  type CustomerPurchaseFilter,
  type CustomerPurchaseListQuery,
  type CustomerPurchasePage,
  type CustomerPurchaseRow,
  type CustomerPurchaseViewer,
} from './customer-purchase-list.manager';
import type { CustomerPurchaseMetrics, CustomerPurchaseSummary } from './domain/customer-purchase-metrics';

@Injectable()
export class CustomerPurchasesService {
  constructor(private readonly manager: CustomerPurchaseListManager) {}

  list(query: CustomerPurchaseListQuery, viewer: CustomerPurchaseViewer): Promise<CustomerPurchasePage> {
    return this.manager.list(query, viewer);
  }

  async export(filter: CustomerPurchaseFilter, viewer: CustomerPurchaseViewer): Promise<{ rows: CustomerPurchaseRow[] }> {
    return { rows: await this.manager.exportRows(filter, viewer) };
  }

  detail(userId: string): Promise<CustomerPurchaseMetrics | null> {
    return this.manager.detail(userId);
  }

  summary(): Promise<CustomerPurchaseSummary> {
    return this.manager.summary();
  }
}
