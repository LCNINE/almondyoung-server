import { applyDecorators } from '@nestjs/common';
import { IsISO8601, Matches } from 'class-validator';

const ZONED_DATE_TIME =
  /^\d{4}-\d{2}-\d{2}T([01]\d|2[0-3]):[0-5]\d(:[0-5]\d(\.\d{1,3})?)?(Z|[+-]([01]\d|2[0-3]):[0-5]\d)$/;

/** 달력에 없는 날짜와 시간대 없는 일시를 막는다. 시간대가 없으면 서버(UTC) 기준으로 읽혀 9시간 어긋난다. */
export const IsZonedDateTime = () =>
  applyDecorators(
    IsISO8601({ strict: true }),
    Matches(ZONED_DATE_TIME, {
      message: '$property 는 시간대가 있는 일시여야 합니다 (예: 2026-12-29T00:00:00+09:00).',
    }),
  );
