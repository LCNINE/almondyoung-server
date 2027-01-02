import { Injectable } from '@nestjs/common';
import { AnyTx } from '@app/db';
import { DbTransaction } from '../../catalog.types';
import { ProductAddonInput, ProductAddonRecommendationDto, ProductAddonView } from './product-addon.dto';
import { ProductAddonManager } from './product-addon.manager';
import { ProductAddonRecommendationReader } from './product-addon-recommendation.reader';
import { ProductAddonReader } from './product-addon.reader';

@Injectable()
export class ProductAddonService {
  constructor(
    private readonly reader: ProductAddonReader,
    private readonly manager: ProductAddonManager,
    private readonly recommendationReader: ProductAddonRecommendationReader,
  ) {}

  list(masterId: string, versionId: string, tx?: DbTransaction): Promise<ProductAddonView[]> {
    return this.reader.viewsForVersion(masterId, versionId, tx);
  }

  async replace(
    masterId: string,
    versionId: string,
    addons: ProductAddonInput[],
    tx?: DbTransaction,
    editorId?: string,
  ): Promise<ProductAddonView[]> {
    await this.manager.replaceForDraft(masterId, versionId, addons, tx, editorId);

    return this.reader.viewsForVersion(masterId, versionId, tx);
  }

  recommend(masterId: string, tx?: AnyTx): Promise<ProductAddonRecommendationDto[]> {
    return this.recommendationReader.recommend(masterId, tx);
  }
}
