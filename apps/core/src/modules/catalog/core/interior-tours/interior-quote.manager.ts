import { randomBytes } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DbService, InjectDb } from '@app/db';
import { InjectPublisher, type PublisherFor } from '@app/events';
import { BadRequestError, ConflictError, NotFoundError, TooManyRequestsError } from '@app/shared';
import { INTERIOR_STREAM } from '@packages/event-contracts/streams/interior.stream';
import { and, count, eq, gt } from 'drizzle-orm';
import {
  CustomerPrintFileClient,
  CustomerPrintFileNotFoundError,
} from '../../../print-order/clients/customer-print-file.client';
import { type PimSchema, pimSchema } from '../../schema/catalog.schema';
import { type CreateInteriorQuoteDto, INTERIOR_QUOTE_REFERENCE_MAX } from './dto';
import { InteriorTourReader, type InteriorTourRow } from './interior-tour.reader';

const { interiorQuoteRequests } = pimSchema;

// file-service 의 INTERIOR_QUOTE_FILE_CONTEXT_ID 와 같아야 한다
const QUOTE_FILE_CONTEXT = 'interior-quote-file';

const MAIL_IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp'];

const DAY_MS = 24 * 60 * 60 * 1000;
const DAILY_LIMIT = 5;
const SHARE_DAYS = 90;
// 영상을 끝까지 볼 수 있게 한 시간 연다
const LINK_EXPIRES_SEC = 3600;

@Injectable()
export class InteriorQuoteManager {
  constructor(
    @InjectDb() private readonly db: DbService<PimSchema>,
    @InjectPublisher(INTERIOR_STREAM) private readonly events: PublisherFor<typeof INTERIOR_STREAM>,
    private readonly reader: InteriorTourReader,
    private readonly files: CustomerPrintFileClient,
    private readonly config: ConfigService,
  ) {}

  async submit(customerId: string, dto: CreateInteriorQuoteDto): Promise<void> {
    assertComplete(dto);

    const [existing] = await this.db.db
      .select({ customerId: interiorQuoteRequests.customerId })
      .from(interiorQuoteRequests)
      .where(eq(interiorQuoteRequests.id, dto.id));
    if (existing) {
      if (existing.customerId !== customerId) throw new ConflictError('이미 쓰인 신청 번호입니다.');
      return;
    }

    await this.assertUnderDailyLimit(customerId);

    const published = await this.reader.findPublished();
    const tours = dto.tourIds.map((id) => {
      const tour = published.find((row) => row.id === id);
      if (!tour) throw new BadRequestError('고른 매장을 찾을 수 없습니다. 다시 골라 주세요.');
      return tour;
    });
    const recipient = recipientOf(tours, published);

    const mailFiles = await Promise.all(
      dto.files.map(async ({ fileId, kind }) => ({
        fileId,
        kind,
        isImage: MAIL_IMAGE_TYPES.includes(await this.ownFileType(fileId, customerId)),
      })),
    );

    const shareToken = randomBytes(32).toString('base64url');
    const areaM2 = dto.areaM2 ?? null;
    const note = dto.note || null;
    const files = dto.files.map(({ fileId, kind }) => ({ fileId, kind }));

    await this.db.run(async (trx) => {
      const [created] = await trx
        .insert(interiorQuoteRequests)
        .values({
          id: dto.id,
          customerId,
          contactId: recipient.contactId,
          tourIds: dto.tourIds,
          likes: dto.likes,
          region: dto.region,
          areaM2,
          timing: dto.timing,
          budget: dto.budget,
          note,
          customerName: dto.name,
          customerPhone: dto.phone,
          files,
          shareToken,
        })
        .onConflictDoNothing({ target: interiorQuoteRequests.id })
        .returning({ createdAt: interiorQuoteRequests.createdAt });
      if (!created) return;

      await this.events.enqueue(
        {
          idempotencyKey: `interior-quote-requested:${dto.id}`,
          eventType: 'InteriorQuoteRequested',
          aggregateId: dto.id,
          partitionKey: dto.id,
          payload: {
            requestId: dto.id,
            contactId: recipient.contactId,
            recipientEmail: recipient.email,
            customerName: dto.name,
            customerPhone: dto.phone,
            tours: tours.map((tour) => ({
              id: tour.id,
              name: tour.name,
              categoryName: tour.categoryName,
              photoUrl: this.publicPhotoUrl(tour.photoFileIds[0]),
              has3d: tour.siteUrl !== null,
            })),
            likes: dto.likes,
            region: dto.region,
            areaM2,
            timing: dto.timing,
            budget: dto.budget,
            note,
            files: mailFiles,
            shareToken,
            requestedAt: created.createdAt.toISOString(),
          },
        },
        trx,
      );
    });
  }

  // 메일을 받은 사람이면 로그인 없이 연다. 열쇠를 모르거나, 그 신청의 파일이 아니거나, 기한이 지났으면 모두 404
  async openSharedFile(shareToken: string, fileId: string): Promise<string> {
    const [request] = await this.db.db
      .select({ customerId: interiorQuoteRequests.customerId, files: interiorQuoteRequests.files })
      .from(interiorQuoteRequests)
      .where(
        and(
          eq(interiorQuoteRequests.shareToken, shareToken),
          gt(interiorQuoteRequests.createdAt, new Date(Date.now() - SHARE_DAYS * DAY_MS)),
        ),
      );
    if (!request?.files.some((file) => file.fileId === fileId)) {
      throw new NotFoundError('Interior quote file not found');
    }

    try {
      return await this.files.link(fileId, request.customerId, LINK_EXPIRES_SEC);
    } catch (error) {
      if (error instanceof CustomerPrintFileNotFoundError) throw new NotFoundError('Interior quote file not found');
      throw error;
    }
  }

  private async assertUnderDailyLimit(customerId: string): Promise<void> {
    const [row] = await this.db.db
      .select({ total: count() })
      .from(interiorQuoteRequests)
      .where(
        and(
          eq(interiorQuoteRequests.customerId, customerId),
          gt(interiorQuoteRequests.createdAt, new Date(Date.now() - DAY_MS)),
        ),
      );
    if ((row?.total ?? 0) >= DAILY_LIMIT) {
      throw new TooManyRequestsError('오늘은 신청을 더 보낼 수 없어요. 내일 다시 신청해 주세요.');
    }
  }

  private async ownFileType(fileId: string, customerId: string): Promise<string> {
    const file = await this.files.inspect(fileId).catch((error: unknown) => {
      if (error instanceof CustomerPrintFileNotFoundError) return null;
      throw error;
    });
    if (file?.uploadedBy !== customerId || file.contextId !== QUOTE_FILE_CONTEXT || file.status !== 'active') {
      throw new BadRequestError('올린 파일을 확인할 수 없습니다. 다시 올려 주세요.');
    }
    return file.mimeType;
  }

  private publicPhotoUrl(fileId: string | undefined): string | null {
    const baseUrl = this.config.get<string>('FILE_SERVICE_URL');
    return fileId && baseUrl ? `${baseUrl.replace(/\/+$/, '')}/files/public/${fileId}` : null;
  }
}

function assertComplete(dto: CreateInteriorQuoteDto): void {
  const ofKind = (kind: string) => dto.files.filter((file) => file.kind === kind).length;
  const references = dto.tourIds.length + ofKind('reference');
  if (references < 1 || references > INTERIOR_QUOTE_REFERENCE_MAX) {
    throw new BadRequestError(`마음에 드는 사진을 1~${INTERIOR_QUOTE_REFERENCE_MAX}장 골라 주세요.`);
  }
  if (dto.areaM2 === undefined && ofKind('lease') === 0) {
    throw new BadRequestError('넓이를 적거나 임대차계약서를 올려 주세요.');
  }
}

// 고른 매장의 시공사에게 보낸다. 내 사진만 골랐으면 가장 많은 매장을 맡은 시공사다
export function recipientOf(
  tours: Pick<InteriorTourRow, 'contactId' | 'contactEmail'>[],
  published: Pick<InteriorTourRow, 'contactId' | 'contactEmail'>[],
): { contactId: string; email: string } {
  const emails = new Map<string, string>();
  const totals = new Map<string, number>();
  for (const { contactId, contactEmail } of tours.length > 0 ? tours : published) {
    if (!contactId || !contactEmail) continue;
    emails.set(contactId, contactEmail);
    totals.set(contactId, (totals.get(contactId) ?? 0) + 1);
  }
  const [top] = [...totals].sort((a, b) => b[1] - a[1]);
  const email = top && emails.get(top[0]);
  if (!top || !email) throw new ConflictError('지금은 온라인 신청을 받지 않는 매장입니다. 전화로 문의해 주세요.');
  return { contactId: top[0], email };
}
