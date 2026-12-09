import { Injectable } from '@nestjs/common';
import { CustomerPrintProgressReader, type CustomerPrintProgressView } from './customer-print-progress.reader';
import { CustomerFileRejectionReader, type CustomerFileRejectionView } from './customer-file-rejection.reader';
import { PrintFileReuploadManager } from './print-file-reupload.manager';

@Injectable()
export class StorePrintOrdersService {
  constructor(
    private readonly rejections: CustomerFileRejectionReader,
    private readonly reupload: PrintFileReuploadManager,
    private readonly progressReader: CustomerPrintProgressReader,
  ) {}

  fileRejections(customerId: string): Promise<CustomerFileRejectionView[]> {
    return this.rejections.forCustomer(customerId);
  }

  progress(customerId: string, channelOrderItemIds: string[]): Promise<CustomerPrintProgressView[]> {
    return this.progressReader.forCustomer(customerId, channelOrderItemIds);
  }

  reuploadFile(customerId: string, salesOrderLineId: string, fileId: string): Promise<void> {
    return this.reupload.reupload(customerId, salesOrderLineId, fileId);
  }
}
