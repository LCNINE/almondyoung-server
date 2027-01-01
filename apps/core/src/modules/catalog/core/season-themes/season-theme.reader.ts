import { Injectable } from '@nestjs/common';
import { NotFoundError } from '@app/shared';
import { DbService, InjectDb } from '@app/db';
import { and, desc, eq, gt, isNull, lt, lte, ne, SQL } from 'drizzle-orm';
import { type PimSchema, pimSchema } from '../../schema/catalog.schema';
import { DbTransaction } from '../../catalog.types';
import { SeasonThemeEntity } from '../../schema/catalog.schema.types';

const { seasonThemes } = pimSchema;

@Injectable()
export class SeasonThemeReader {
  constructor(@InjectDb() private readonly db: DbService<PimSchema>) {}

  async findById(id: string, tx?: DbTransaction): Promise<SeasonThemeEntity> {
    return this.db.run(async (trx) => {
      const [theme] = await trx
        .select()
        .from(seasonThemes)
        .where(and(eq(seasonThemes.id, id), isNull(seasonThemes.deletedAt)))
        .limit(1);

      if (!theme) {
        throw new NotFoundError(`Season theme not found: ${id}`);
      }

      return theme;
    }, tx);
  }

  async findAll(tx?: DbTransaction): Promise<SeasonThemeEntity[]> {
    return this.db.run(
      (trx) =>
        trx
          .select()
          .from(seasonThemes)
          .where(isNull(seasonThemes.deletedAt))
          .orderBy(desc(seasonThemes.displayStartAt)),
      tx,
    );
  }

  /** 스토어프론트용. 활성 + 게시기간 내. 기간이 겹치지 않으므로 많아야 하나다 */
  async findPublic(now: Date = new Date(), tx?: DbTransaction): Promise<SeasonThemeEntity[]> {
    return this.db.run(
      (trx) =>
        trx
          .select()
          .from(seasonThemes)
          .where(
            and(
              isNull(seasonThemes.deletedAt),
              eq(seasonThemes.isActive, true),
              lte(seasonThemes.displayStartAt, now),
              gt(seasonThemes.displayEndAt, now),
            ),
          )
          .limit(1),
      tx,
    );
  }

  /** 켜져 있고 기간이 겹치는 다른 테마 */
  async findOverlapping(
    period: { startAt: Date; endAt: Date; excludeId?: string },
    tx?: DbTransaction,
  ): Promise<SeasonThemeEntity | undefined> {
    return this.db.run(async (trx) => {
      const conditions: SQL[] = [
        isNull(seasonThemes.deletedAt),
        eq(seasonThemes.isActive, true),
        lt(seasonThemes.displayStartAt, period.endAt),
        gt(seasonThemes.displayEndAt, period.startAt),
      ];

      if (period.excludeId) {
        conditions.push(ne(seasonThemes.id, period.excludeId));
      }

      const [theme] = await trx
        .select()
        .from(seasonThemes)
        .where(and(...conditions))
        .limit(1);

      return theme;
    }, tx);
  }
}
