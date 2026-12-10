import { Injectable } from '@nestjs/common';
import { PrintOrderReader, type CustomerLineProgressRow } from './print-order.reader';

export type CustomerPrintProgressStatus = 'received' | 'in_production' | 'shipped' | 'delivered';

export interface CustomerPrintProgressView {
  salesOrderLineId: string;
  channelOrderItemId: string | null;
  status: CustomerPrintProgressStatus;
  trackingNumber?: string;
}

// 대기·실패·취소 줄은 고객에게 보여 줄 진행 단계가 없어 뺀다
export function customerPrintProgressStatus(
  row: Pick<CustomerLineProgressRow, 'status' | 'vendorInProduction'>,
): CustomerPrintProgressStatus | null {
  if (row.status === 'submitted') return row.vendorInProduction ? 'in_production' : 'received';
  if (row.status === 'shipped') return 'shipped';
  if (row.status === 'delivered') return 'delivered';

  return null;
}

@Injectable()
export class CustomerPrintProgressReader {
  constructor(private readonly reader: PrintOrderReader) {}

  async forCustomer(customerId: string, channelOrderItemIds: string[]): Promise<CustomerPrintProgressView[]> {
    const rows = await this.reader.customerLineProgress(customerId, channelOrderItemIds);

    return rows.flatMap((row) => {
      const status = customerPrintProgressStatus(row);
      if (!status) return [];

      const view: CustomerPrintProgressView = {
        salesOrderLineId: row.salesOrderLineId,
        channelOrderItemId: row.channelOrderItemId,
        status,
      };
      if (status !== 'received' && status !== 'in_production' && row.trackingNumber) {
        view.trackingNumber = row.trackingNumber;
      }

      return [view];
    });
  }
}
