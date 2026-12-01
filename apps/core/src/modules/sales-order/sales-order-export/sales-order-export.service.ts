import { Injectable } from '@nestjs/common';
import { BadRequestError } from '@app/shared';
import {
  CreateSalesOrderExportDto,
  SalesOrderExportCreatedDto,
  SalesOrderExportListDto,
  SalesOrderExportRowsDto,
} from './sales-order-export.dto';
import { SalesOrderExportManager } from './sales-order-export.manager';
import { SalesOrderExportReader } from './sales-order-export.reader';
import { SalesOrderExportRequest } from './sales-order-export.types';

@Injectable()
export class SalesOrderExportService {
  constructor(
    private readonly manager: SalesOrderExportManager,
    private readonly reader: SalesOrderExportReader,
  ) {}

  create(dto: CreateSalesOrderExportDto, requestedBy: string): Promise<SalesOrderExportCreatedDto> {
    return this.manager.create(toRequest(dto), requestedBy);
  }

  async listMine(requestedBy: string): Promise<SalesOrderExportListDto> {
    return { data: await this.reader.listMine(requestedBy) };
  }

  rows(id: string, requestedBy: string, page: number): Promise<SalesOrderExportRowsDto> {
    return this.reader.rows(id, requestedBy, page);
  }

  markDownloaded(id: string, requestedBy: string): Promise<void> {
    return this.manager.markDownloaded(id, requestedBy);
  }
}

function toRequest(dto: CreateSalesOrderExportDto): SalesOrderExportRequest {
  if (dto.scope === 'selected' && dto.salesOrderIds) {
    return { scope: 'selected', salesOrderIds: dto.salesOrderIds, salesOrderLineIds: dto.salesOrderLineIds };
  }

  if (dto.scope === 'filter' && dto.filter) {
    return { scope: 'filter', filter: dto.filter };
  }

  throw new BadRequestError('scope 에 맞는 salesOrderIds 또는 filter 가 필요합니다.');
}
