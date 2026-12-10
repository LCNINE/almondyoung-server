import { Injectable } from '@nestjs/common';
import { DbTransaction } from '../../catalog.types';
import { ProductAddonInput, ProductAddonView } from './product-addon.dto';
import { ProductAddonManager } from './product-addon.manager';
import { ProductAddonReader } from './product-addon.reader';

@Injectable()
export class ProductAddonService {
  constructor(
    private readonly reader: ProductAddonReader,
    private readonly manager: ProductAddonManager,
  ) {}

  list(masterId: string, versionId: string, tx?: DbTransaction): Promise<ProductAddonView[]> {
    return this.reader.viewsForVersion(masterId, versionId, tx);
  }

  async replace(masterId: string, versionId: string, addons: ProductAddonInput[], tx?: DbTransaction): Promise<ProductAddonView[]> {
    await this.manager.replaceForDraft(masterId, versionId, addons, tx);

    return this.reader.viewsForVersion(masterId, versionId, tx);
  }
}
