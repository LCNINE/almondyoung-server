import { Injectable } from '@nestjs/common';
import {
  CreateManualOrderVendorDto,
  LookupManualOrderNosDto,
  LookupManualOrderProductMatchesDto,
  ManualOrderColumnMappingDto,
  ManualOrderNoListDto,
  ManualOrderProductMatchListDto,
  ManualOrderVendorDto,
  ManualOrderVendorListDto,
  UpdateManualOrderVendorDto,
  UpsertManualOrderProductMatchesDto,
} from './manual-order-vendors.dto';
import { ManualOrderVendorsManager } from './manual-order-vendors.manager';
import { ManualOrderVendorsReader } from './manual-order-vendors.reader';

@Injectable()
export class ManualOrderVendorsService {
  constructor(
    private readonly reader: ManualOrderVendorsReader,
    private readonly manager: ManualOrderVendorsManager,
  ) {}

  async list(): Promise<ManualOrderVendorListDto> {
    return { data: await this.reader.list() };
  }

  create(dto: CreateManualOrderVendorDto): Promise<ManualOrderVendorDto> {
    return this.manager.create(dto);
  }

  update(id: string, dto: UpdateManualOrderVendorDto): Promise<ManualOrderVendorDto> {
    return this.manager.update(id, dto);
  }

  saveColumnMapping(id: string, dto: ManualOrderColumnMappingDto): Promise<ManualOrderVendorDto> {
    return this.manager.saveColumnMapping(id, { headerRow: dto.headerRow, columns: dto.columns });
  }

  async lookupMatches(id: string, dto: LookupManualOrderProductMatchesDto): Promise<ManualOrderProductMatchListDto> {
    return { data: await this.reader.findMatches(id, dto.items) };
  }

  async lookupOrderNos(id: string, dto: LookupManualOrderNosDto): Promise<ManualOrderNoListDto> {
    return { data: await this.reader.findExistingOrderNos(id, dto.orderNos) };
  }

  upsertMatches(id: string, dto: UpsertManualOrderProductMatchesDto): Promise<void> {
    return this.manager.upsertMatches(id, dto.items);
  }
}
