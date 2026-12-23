import { Injectable } from '@nestjs/common';
import { eq, sql } from 'drizzle-orm';
import { type AnyTx, DbService, InjectTypedDb } from '@app/db';
import { BadRequestError, NotFoundError } from '@app/shared';
import { pimSchema, ProductAddon, productMasterVersions } from '../../schema/catalog.schema';
import { DbTransaction } from '../../catalog.types';
import { lockProductMasters } from '../products/services/product-master-lock';
import { assertDraftEditor } from '../products/services/draft-owner';
import { ProductAddonInput } from './product-addon.dto';
import { ProductAddonReader } from './product-addon.reader';

export class ProductAddonInvalidError extends BadRequestError {}

export async function lockProductAddonLinks(tx: Pick<AnyTx, 'execute'>): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext('catalog:product-addons'))`);
}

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
    editorId?: string,
  ): Promise<void> {
    await this.dbService.run(async (trx) => {
      await lockProductAddonLinks(trx);
      await lockProductMasters(trx, [masterId]);
      await this.assertDraftVersion(masterId, versionId, trx);
      await assertDraftEditor(trx, versionId, editorId);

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
        throw new ProductAddonInvalidError(await this.notFoundMessage(addon, tx));
      }
    }

    const nested = await this.reader.activeAddonsOf([...new Set(addons.map((a) => a.masterId))], tx);
    for (const [, linkedAddons] of nested) {
      if (linkedAddons.length > 0) {
        throw new ProductAddonInvalidError('선택 옵션이 있는 상품은 연결할 수 없습니다.');
      }
    }
  }

  async remapLinkedVariants(masterId: string, renamed: Map<string, string>, tx: DbTransaction): Promise<string[]> {
    if (renamed.size === 0) return [];

    const linking = await this.reader.versionsLinking(masterId, tx);
    if (linking.length === 0) return [];

    // 연결한 상품은 잠그지 않는다. 그 상품의 게시·연결 저장도 이 잠금을 먼저 잡으므로 여기서 줄을 선다
    await lockProductAddonLinks(tx);

    const activeChanged: string[] = [];
    for (const version of await this.reader.versionsLinking(masterId, tx)) {
      const addons = version.addons.map((addon) => {
        const next = addon.masterId === masterId ? renamed.get(addon.variantId) : undefined;

        return next ? { ...addon, variantId: next } : addon;
      });

      if (addons.every((addon, index) => addon === version.addons[index])) continue;

      await tx.update(productMasterVersions).set({ addons }).where(eq(productMasterVersions.id, version.versionId));

      if (version.status === 'active') {
        activeChanged.push(version.masterId);
      }
    }

    return activeChanged;
  }

  private async notFoundMessage(addon: ProductAddon, tx: DbTransaction): Promise<string> {
    const described = await this.reader.describeVariant(addon.masterId, addon.variantId, tx);
    const target = described
      ? [described.productName, described.optionText].filter(Boolean).join(' ')
      : `상품 ${addon.masterId}, 품목 ${addon.variantId}`;

    return `연결한 품목을 찾을 수 없습니다: ${target || `품목 ${addon.variantId}`}. 그 상품의 판매 중인 품목으로 다시 연결해 주세요.`;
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
