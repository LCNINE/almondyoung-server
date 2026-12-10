import { Injectable } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import { DbService, InjectTypedDb } from '@app/db';
import { BadRequestError, NotFoundError } from '@app/shared';
import { pimSchema, ProductAddon, productMasterVersions } from '../../schema/catalog.schema';
import { DbTransaction } from '../../catalog.types';
import { lockProductMasters } from '../products/services/product-master-lock';
import { ProductAddonInput } from './product-addon.dto';
import { ProductAddonReader } from './product-addon.reader';

@Injectable()
export class ProductAddonManager {
  constructor(
    @InjectTypedDb<typeof pimSchema>()
    private readonly dbService: DbService<typeof pimSchema>,
    private readonly reader: ProductAddonReader,
  ) {}

  async replaceForDraft(masterId: string, versionId: string, addons: ProductAddonInput[], tx?: DbTransaction): Promise<void> {
    await this.dbService.run(async (trx) => {
      await lockProductMasters(trx, [masterId]);
      await this.assertDraftVersion(masterId, versionId, trx);

      const normalized: ProductAddon[] = addons.map((addon, index) => ({
        masterId: addon.masterId,
        variantId: addon.variantId,
        label: addon.label?.trim() ? addon.label.trim() : null,
        sortOrder: index,
      }));

      await this.assertValid(masterId, normalized, trx);
      await trx
        .update(productMasterVersions)
        .set({ addons: normalized, updatedAt: new Date() })
        .where(eq(productMasterVersions.id, versionId));
    }, tx);
  }

  async assertValid(masterId: string, addons: ProductAddon[], tx: DbTransaction): Promise<void> {
    if (addons.length === 0) return;

    const variantIds = addons.map((a) => a.variantId);
    if (new Set(variantIds).size !== variantIds.length) {
      throw new BadRequestError('The same addon variant is linked more than once');
    }
    if (addons.some((a) => a.masterId === masterId)) {
      throw new BadRequestError('A product cannot be linked as its own addon');
    }
    if (await this.reader.isAddonOfAnother(masterId, tx)) {
      throw new BadRequestError('This product is another product\'s addon, so it cannot have addons of its own');
    }

    for (const addon of addons) {
      const found = await this.reader.findActiveVariant(addon.masterId, addon.variantId, tx);
      if (!found) {
        throw new BadRequestError(`Variant ${addon.variantId} is not in the active version of product ${addon.masterId}`);
      }
    }

    const nested = await this.reader.activeAddonsOf([...new Set(addons.map((a) => a.masterId))], tx);
    for (const [linkedMasterId, linkedAddons] of nested) {
      if (linkedAddons.length > 0) {
        throw new BadRequestError(`Product ${linkedMasterId} has addons of its own, so it cannot be linked as an addon`);
      }
    }
  }

  private async assertDraftVersion(masterId: string, versionId: string, tx: DbTransaction): Promise<void> {
    const [version] = await tx
      .select({ masterId: productMasterVersions.masterId, status: productMasterVersions.status })
      .from(productMasterVersions)
      .where(eq(productMasterVersions.id, versionId))
      .limit(1);

    if (!version || version.masterId !== masterId) {
      throw new NotFoundError(`Version ${versionId} of master ${masterId} not found`);
    }
    if (version.status !== 'draft') {
      throw new BadRequestError('Addons can only be modified on draft versions');
    }
  }
}
