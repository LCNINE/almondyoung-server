import { Injectable } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import { DbService, InjectTypedDb } from '@app/db';
import { BadRequestError, NotFoundError } from '@app/shared';
import { pimSchema, ProductAddon, productMasterVersions } from '../../schema/catalog.schema';
import { DbTransaction } from '../../catalog.types';
import { lockProductMasters } from '../products/services/product-master-lock';
import { ProductAddonInput } from './product-addon.dto';
import { ProductAddonReader } from './product-addon.reader';

export class ProductAddonInvalidError extends BadRequestError {}

@Injectable()
export class ProductAddonManager {
  constructor(
    @InjectTypedDb<typeof pimSchema>()
    private readonly dbService: DbService<typeof pimSchema>,
    private readonly reader: ProductAddonReader,
  ) {}

  async replaceForDraft(
    masterId: string,
    versionId: string,
    addons: ProductAddonInput[],
    tx?: DbTransaction,
  ): Promise<void> {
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
      throw new ProductAddonInvalidError('같은 품목을 두 번 연결했습니다.');
    }
    if (addons.some((a) => a.masterId === masterId)) {
      throw new ProductAddonInvalidError('자기 상품은 연결할 수 없습니다.');
    }
    if (await this.reader.isAddonOfAnother(masterId, tx)) {
      throw new ProductAddonInvalidError('다른 상품의 선택 옵션인 상품에는 선택 옵션을 붙일 수 없습니다.');
    }

    for (const addon of addons) {
      const found = await this.reader.findActiveVariant(addon.masterId, addon.variantId, tx);
      if (!found) {
        throw new ProductAddonInvalidError('연결한 품목을 찾을 수 없습니다.');
      }
    }

    const nested = await this.reader.activeAddonsOf([...new Set(addons.map((a) => a.masterId))], tx);
    for (const [, linkedAddons] of nested) {
      if (linkedAddons.length > 0) {
        throw new ProductAddonInvalidError('선택 옵션이 있는 상품은 연결할 수 없습니다.');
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
      throw new NotFoundError('버전을 찾을 수 없습니다.');
    }
    if (version.status !== 'draft') {
      throw new BadRequestError('초안에서만 고칠 수 있습니다.');
    }
  }
}
