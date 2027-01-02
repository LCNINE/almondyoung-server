import { Injectable } from '@nestjs/common';
import { BadRequestError, ConflictError, NotFoundError } from '@app/shared';
import { DbService, InjectDb } from '@app/db';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { type PimSchema, pimSchema } from '../../schema/catalog.schema';
import { DbTransaction } from '../../catalog.types';
import { SeasonThemeEntity } from '../../schema/catalog.schema.types';
import { CreateSeasonThemeDto, UpdateSeasonThemeDto } from './dto';
import { SeasonThemeReader } from './season-theme.reader';

const { seasonThemes } = pimSchema;

type Schedule = { displayStartAt: Date; displayEndAt: Date; isActive: boolean };

@Injectable()
export class SeasonThemeManager {
  constructor(
    @InjectDb() private readonly db: DbService<PimSchema>,
    private readonly reader: SeasonThemeReader,
  ) {}

  async create(dto: CreateSeasonThemeDto, actorId?: string, tx?: DbTransaction): Promise<SeasonThemeEntity> {
    return this.db.run(async (trx) => {
      const schedule: Schedule = {
        displayStartAt: new Date(dto.displayStartAt),
        displayEndAt: new Date(dto.displayEndAt),
        isActive: dto.isActive ?? true,
      };

      await lockSchedules(trx);
      await this.assertSchedule(schedule, trx);

      const [created] = await trx
        .insert(seasonThemes)
        .values({ kind: dto.kind, intensity: dto.intensity, ...schedule, createdBy: actorId, updatedBy: actorId })
        .returning();

      if (!created) {
        throw new Error('Season theme insert returned no row');
      }

      return created;
    }, tx);
  }

  async update(
    id: string,
    dto: UpdateSeasonThemeDto,
    actorId?: string,
    tx?: DbTransaction,
  ): Promise<SeasonThemeEntity> {
    return this.db.run(async (trx) => {
      await lockSchedules(trx);

      const existing = await this.reader.findById(id, trx);

      const schedule: Schedule = {
        displayStartAt: dto.displayStartAt === undefined ? existing.displayStartAt : new Date(dto.displayStartAt),
        displayEndAt: dto.displayEndAt === undefined ? existing.displayEndAt : new Date(dto.displayEndAt),
        isActive: dto.isActive ?? existing.isActive,
      };

      await this.assertSchedule(schedule, trx, id);

      const [updated] = await trx
        .update(seasonThemes)
        .set({
          ...schedule,
          intensity: dto.intensity ?? existing.intensity,
          updatedBy: actorId,
          updatedAt: new Date(),
        })
        .where(and(eq(seasonThemes.id, id), isNull(seasonThemes.deletedAt)))
        .returning();

      if (!updated) {
        throw new NotFoundError(`Season theme not found: ${id}`);
      }

      return updated;
    }, tx);
  }

  async softDelete(id: string, actorId?: string, tx?: DbTransaction): Promise<void> {
    return this.db.run(async (trx) => {
      const now = new Date();

      const [deleted] = await trx
        .update(seasonThemes)
        .set({ deletedAt: now, deletedBy: actorId, isActive: false, updatedAt: now, updatedBy: actorId })
        .where(and(eq(seasonThemes.id, id), isNull(seasonThemes.deletedAt)))
        .returning({ id: seasonThemes.id });

      if (!deleted) {
        throw new NotFoundError(`Season theme not found: ${id}`);
      }
    }, tx);
  }

  private async assertSchedule(schedule: Schedule, tx: DbTransaction, excludeId?: string): Promise<void> {
    if (schedule.displayEndAt <= schedule.displayStartAt) {
      throw new BadRequestError('게시 종료 일시는 시작 일시보다 뒤여야 합니다.');
    }

    if (!schedule.isActive) return;

    const overlapping = await this.reader.findOverlapping(
      { startAt: schedule.displayStartAt, endAt: schedule.displayEndAt, excludeId },
      tx,
    );

    if (overlapping) {
      throw new ConflictError('켜져 있는 다른 테마와 기간이 겹칩니다. 기간을 바꾸거나 그 테마를 먼저 꺼 주세요.');
    }
  }
}

/** 겹침 확인과 저장 사이에 다른 관리자의 저장이 끼어들지 못하게 한 줄로 세운다. */
async function lockSchedules(tx: DbTransaction): Promise<void> {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('catalog:season-themes'))`);
}
