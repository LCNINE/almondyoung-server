import { Injectable } from '@nestjs/common';
import { DbService, InjectTypedDb } from '@app/db';
import { BadRequestError, ConflictError, NotFoundError } from '@app/shared';
import { count, eq } from 'drizzle-orm';
import { DbTx, wmsSchema, wmsTables } from '../../inventory/schema/inventory.schema';
import { normalizeDeliveryMessagePhrase } from './delivery-message-phrase.rules';
import { DeliveryMessagePhraseDto } from './dto/delivery-message-phrase.dto';

const MAX_PHRASES = 30;

const P = wmsTables.deliveryMessagePhrases;

@Injectable()
export class DeliveryMessagePhraseManager {
  constructor(
    @InjectTypedDb<typeof wmsSchema>()
    private readonly dbService: DbService<typeof wmsSchema>,
  ) {}

  async create(raw: string, createdBy: string | null, tx?: DbTx): Promise<DeliveryMessagePhraseDto> {
    const phrase = normalizeDeliveryMessagePhrase(raw);

    return this.dbService.run(async (trx) => {
      const [existing] = await trx.select({ count: count() }).from(P);

      if (existing.count >= MAX_PHRASES) {
        throw new BadRequestError(`강조 문구는 ${MAX_PHRASES}개까지 넣을 수 있습니다.`);
      }

      const [created] = await trx
        .insert(P)
        .values({ phrase, createdBy })
        .onConflictDoNothing({ target: P.phrase })
        .returning({ id: P.id, phrase: P.phrase });

      if (!created) {
        throw new ConflictError('이미 있는 문구입니다.');
      }

      return created;
    }, tx);
  }

  async remove(id: string, tx?: DbTx): Promise<void> {
    return this.dbService.run(async (trx) => {
      const [removed] = await trx.delete(P).where(eq(P.id, id)).returning({ id: P.id });

      if (!removed) {
        throw new NotFoundError('이미 지워진 문구입니다.');
      }
    }, tx);
  }
}
