import { Injectable } from '@nestjs/common';
import { and, desc, eq, inArray, isNull } from 'drizzle-orm';
import { AnyTx, DbService, InjectTypedDb } from '@app/db';
import { DbTransaction } from '../../catalog.types';
import {
  pimSchema,
  productMasterVariants,
  productMasters,
  productMasterVersions,
  productVariants,
} from '../../schema/catalog.schema';

/** `sales_order_lines.product_name` 은 varchar(255) 다. */
const PRODUCT_NAME_MAX_LENGTH = 255;

export interface VariantDisplayName {
  variantId: string;
  name: string;
}

/**
 * 판매주문 줄에 적을 품목 이름을 catalog 가 내준다 — 주문 쪽이 catalog 표를 직접 읽지 않게 하는 문이다.
 * 조인 축은 `buildChannelListingLookupQuery` 와 같다(품목 active · 버전 active/미삭제 · 마스터 미삭제).
 */
@Injectable()
export class VariantDisplayNameReader {
  constructor(
    @InjectTypedDb<typeof pimSchema>()
    private readonly dbService: DbService<typeof pimSchema>,
  ) {}

  /**
   * 품목마다 «최신 버전 상품명 + (품목 이름이 있으면 ' ' + 품목 이름)».
   * 품목·버전·마스터가 지워졌거나 품목이 active 가 아니면 결과에서 빠진다.
   */
  async namesOf(variantIds: string[], tx?: AnyTx): Promise<Map<string, string>> {
    const ids = [...new Set(variantIds.filter(Boolean))];
    const names = new Map<string, string>();
    if (ids.length === 0) return names;

    return this.dbService.run(
      async (trx) => {
        // version desc, createdAt desc 로 정렬하므로 품목마다 처음 만나는 행이 최신 버전이다.
        const rows = await trx
          .select({
            variantId: productVariants.id,
            productName: productMasterVersions.name,
            variantName: productVariants.variantName,
          })
          .from(productVariants)
          .innerJoin(productMasterVariants, eq(productMasterVariants.variantId, productVariants.id))
          .innerJoin(productMasterVersions, eq(productMasterVariants.versionId, productMasterVersions.id))
          .innerJoin(productMasters, eq(productMasters.id, productMasterVersions.masterId))
          .where(
            and(
              inArray(productVariants.id, ids),
              eq(productVariants.status, 'active'),
              eq(productMasterVersions.status, 'active'),
              isNull(productMasterVersions.deletedAt),
              isNull(productMasters.deletedAt),
            ),
          )
          .orderBy(desc(productMasterVersions.version), desc(productMasterVersions.createdAt));

        for (const row of rows) {
          if (names.has(row.variantId)) continue;
          const variantName = row.variantName?.trim() ?? '';
          const full = variantName ? `${row.productName} ${variantName}` : row.productName;
          names.set(row.variantId, full.slice(0, PRODUCT_NAME_MAX_LENGTH));
        }
        return names;
      },
      // 호출자 tx 는 병합 스키마일 수 있다 — catalog 표만 읽으므로 catalog tx 로 좁힌다.
      tx as DbTransaction | undefined,
    );
  }
}
