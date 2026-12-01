import { Injectable } from '@nestjs/common';
import {
  ManualOrderVendorCategoryDto,
  ManualOrderVendorCategoryListDto,
  SaveManualOrderVendorCategoryDto,
} from './manual-order-vendor-categories.dto';
import { ManualOrderVendorCategoriesManager } from './manual-order-vendor-categories.manager';
import { ManualOrderVendorCategoriesReader } from './manual-order-vendor-categories.reader';

@Injectable()
export class ManualOrderVendorCategoriesService {
  constructor(
    private readonly reader: ManualOrderVendorCategoriesReader,
    private readonly manager: ManualOrderVendorCategoriesManager,
  ) {}

  async list(): Promise<ManualOrderVendorCategoryListDto> {
    return { data: await this.reader.list() };
  }

  create(dto: SaveManualOrderVendorCategoryDto): Promise<ManualOrderVendorCategoryDto> {
    return this.manager.create(dto.name);
  }

  rename(id: string, dto: SaveManualOrderVendorCategoryDto): Promise<void> {
    return this.manager.rename(id, dto.name);
  }

  remove(id: string): Promise<void> {
    return this.manager.remove(id);
  }
}
