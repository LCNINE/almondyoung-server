import { Injectable } from '@nestjs/common';
import { InjectDb, DbService } from '@app/db';
import { and, eq, inArray, isNull } from 'drizzle-orm';
import {
  type PimSchema,
  productBulkItems,
  productMasters,
  productMasterVersions,
} from '../../../schema/catalog.schema';
import { DbTransaction } from '../../../catalog.types';
import { BulkSessionComboResolver } from './bulk-session.combos';
import { ADDON_NONE, type AddonRefLookup } from './bulk-addons';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const SAME_FILE_NEW_PRODUCT_MESSAGE =
  '같은 파일에서 새로 등록하는 상품은 선택 옵션으로 연결할 수 없습니다. 그 상품을 먼저 게시한 뒤 상품코드로 연결해 주세요.';

// 연결상품 칸은 같은 파일의 상품키, 상품코드, 상품 id 순으로 찾는다
@Injectable()
export class BulkAddonRefReader {
  constructor(
    @InjectDb() private readonly db: DbService<PimSchema>,
    private readonly combos: BulkSessionComboResolver,
  ) {}

  async load(sessionId: string, refs: string[], tx?: DbTransaction): Promise<Map<string, AddonRefLookup>> {
    return this.db.run(async (trx) => {
      const result = new Map<string, AddonRefLookup>();
      const wanted = [...new Set(refs.map((r) => r.trim()).filter((r) => r !== '' && r !== ADDON_NONE))];
      if (wanted.length === 0) return result;

      const masterIdByRef = new Map<string, string>();
      const sameFile = await trx
        .select({ rowKey: productBulkItems.rowKey, kind: productBulkItems.kind, masterId: productBulkItems.masterId })
        .from(productBulkItems)
        .where(and(eq(productBulkItems.sessionId, sessionId), inArray(productBulkItems.rowKey, wanted)));
      for (const item of sameFile) {
        if (item.kind === 'create') result.set(item.rowKey, { error: SAME_FILE_NEW_PRODUCT_MESSAGE });
        else if (item.masterId) masterIdByRef.set(item.rowKey, item.masterId);
      }

      const byCode = wanted.filter((r) => !result.has(r) && !masterIdByRef.has(r));
      if (byCode.length > 0) {
        const coded = await trx
          .select({ masterId: productMasterVersions.masterId, productCode: productMasterVersions.productCode })
          .from(productMasterVersions)
          .innerJoin(productMasters, eq(productMasters.id, productMasterVersions.masterId))
          .where(
            and(
              inArray(productMasterVersions.productCode, byCode),
              eq(productMasterVersions.status, 'active'),
              isNull(productMasters.deletedAt),
              isNull(productMasterVersions.deletedAt),
            ),
          );
        for (const row of coded) {
          if (row.productCode) masterIdByRef.set(row.productCode, row.masterId);
        }
      }

      for (const ref of wanted) {
        if (!result.has(ref) && !masterIdByRef.has(ref) && UUID.test(ref)) masterIdByRef.set(ref, ref);
      }

      const masterIds = [...new Set(masterIdByRef.values())];
      if (masterIds.length === 0) return result;

      const active = await trx
        .select({ masterId: productMasterVersions.masterId, versionId: productMasterVersions.id })
        .from(productMasterVersions)
        .innerJoin(productMasters, eq(productMasters.id, productMasterVersions.masterId))
        .where(
          and(
            inArray(productMasterVersions.masterId, masterIds),
            eq(productMasterVersions.status, 'active'),
            isNull(productMasters.deletedAt),
            isNull(productMasterVersions.deletedAt),
          ),
        );
      const variantsByMaster = new Map<string, Map<string, string>>();
      for (const version of active) {
        variantsByMaster.set(
          version.masterId,
          await this.combos.resolveExisting(version.masterId, version.versionId, trx),
        );
      }

      for (const [ref, masterId] of masterIdByRef) {
        const variantIdByCombination = variantsByMaster.get(masterId);
        if (variantIdByCombination) result.set(ref, { masterId, variantIdByCombination });
        else if (ref !== masterId) result.set(ref, { error: `판매 중인 버전이 없는 상품입니다: ${ref}` });
      }

      return result;
    }, tx);
  }
}
