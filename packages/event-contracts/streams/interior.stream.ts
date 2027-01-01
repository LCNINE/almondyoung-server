/**
 * Interior 스트림 (interior.events.v1)
 *
 * 고객이 넣은 인테리어 견적 신청. notification 이 받아 시공사 담당자에게 메일로 보낸다.
 */

import { z } from 'zod';
import { event, stream } from '../types';

export const INTERIOR_QUOTE_LIKES = ['MOOD', 'COLOR', 'LIGHT', 'COUNTER', 'LAYOUT'] as const;
export const INTERIOR_QUOTE_TIMINGS = ['NOW', 'IN_2_MONTHS', 'AFTER_3_MONTHS', 'UNKNOWN'] as const;
export const INTERIOR_QUOTE_BUDGETS = ['UNDER_10M', '10M_30M', '30M_50M', 'OVER_50M', 'UNDECIDED'] as const;
export const INTERIOR_QUOTE_FILE_KINDS = ['reference', 'lease', 'site', 'plan'] as const;

const InteriorQuoteRequestedSchema = z.object({
  requestId: z.string().uuid(),
  contactId: z.string().uuid(),
  recipientEmail: z.string().email(),
  customerName: z.string().min(1),
  customerPhone: z.string().min(1),
  /** 고른 매장. 사진 주소는 공개 이미지다 */
  tours: z.array(
    z.object({
      id: z.string().uuid(),
      name: z.string(),
      categoryName: z.string(),
      photoUrl: z.string().url().nullable(),
      has3d: z.boolean(),
    }),
  ),
  likes: z.array(z.enum(INTERIOR_QUOTE_LIKES)),
  region: z.string().min(1),
  areaM2: z.number().positive().nullable(),
  timing: z.enum(INTERIOR_QUOTE_TIMINGS),
  budget: z.enum(INTERIOR_QUOTE_BUDGETS),
  note: z.string().nullable(),
  files: z.array(
    z.object({
      fileId: z.string().uuid(),
      kind: z.enum(INTERIOR_QUOTE_FILE_KINDS),
      /** 메일 앱이 그대로 그릴 수 있는 사진인가. 영상·PDF·HEIC 는 아니다 */
      isImage: z.boolean(),
    }),
  ),
  shareToken: z.string().min(1),
  requestedAt: z.string().datetime(),
});

export type InteriorQuoteRequestedPayload = z.infer<typeof InteriorQuoteRequestedSchema>;

export const INTERIOR_STREAM = stream({
  topic: 'interior.events.v1',
  partitions: 3,
  aggregateType: 'InteriorQuoteRequest',
  events: {
    InteriorQuoteRequested: event<'InteriorQuoteRequested', InteriorQuoteRequestedPayload>(
      'InteriorQuoteRequested',
      InteriorQuoteRequestedSchema,
    ),
  },
});
