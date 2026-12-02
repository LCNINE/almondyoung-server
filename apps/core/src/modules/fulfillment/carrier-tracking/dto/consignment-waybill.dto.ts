import { ApiProperty } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsInt, IsISO8601, Matches } from 'class-validator';
import { MAX_PAGE_LIMIT, MAX_PAGE_OFFSET, MAX_PERIOD_DAYS } from '../consignment-waybill.reader';

/** 날짜만 주면 어느 시간대의 하루인지 갈리므로 시각과 시간대를 함께 받는다 */
const WITH_ZONE = /T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/;

function integer(value: unknown): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || !/^(0|[1-9]\d*)$/.test(value)) return Number.NaN;
  return Number(value);
}

export class ConsignmentWaybillQueryDto {
  @ApiProperty({ description: '상자의 가장 늦은 출고 시각이 이 시각 이후(포함)', example: '2026-01-01T00:00:00+09:00' })
  @IsISO8601({ strict: true })
  @Matches(WITH_ZONE, { message: 'from 에 시각과 시간대를 함께 넣어 주세요.' })
  from!: string;

  @ApiProperty({
    description: `이 시각 전(미포함). 기간은 ${MAX_PERIOD_DAYS}일까지`,
    example: '2026-01-08T00:00:00+09:00',
  })
  @IsISO8601({ strict: true })
  @Matches(WITH_ZONE, { message: 'to 에 시각과 시간대를 함께 넣어 주세요.' })
  to!: string;

  @ApiProperty({ description: `한 번에 볼 상자 수(1~${MAX_PAGE_LIMIT})` })
  @Transform(({ value }) => integer(value))
  @IsInt()
  limit!: number;

  @ApiProperty({ description: `건너뛸 상자 수(0~${MAX_PAGE_OFFSET})` })
  @Transform(({ value }) => integer(value))
  @IsInt()
  offset!: number;
}

export class ConsignmentWaybillNumberDto {
  @ApiProperty({ enum: ['current', 'old'], description: 'current = 지금 업체에 알려도 되는 번호' })
  state!: 'current' | 'old';

  @ApiProperty({ enum: ['recalled', 'waybill_not_used'], required: false })
  reason?: 'recalled' | 'waybill_not_used';
}

export class ConsignmentWaybillRowDto {
  @ApiProperty() dispatchAttemptId!: string;
  @ApiProperty() attemptNo!: number;
  @ApiProperty() shipmentId!: string;
  @ApiProperty() shipmentStatus!: string;
  @ApiProperty() carrier!: string;
  @ApiProperty() trackingNo!: string;
  @ApiProperty() dispatchedAt!: Date;
  @ApiProperty({ type: [String], description: '이 상자의 송장 라벨에 찍히는 주문번호' })
  orderNos!: string[];
  @ApiProperty({ type: ConsignmentWaybillNumberDto }) number!: ConsignmentWaybillNumberDto;
  @ApiProperty({ enum: ['scanned', 'unknown'], description: 'unknown = 택배사 접수를 확인하지 못했다' })
  pickup!: 'scanned' | 'unknown';
}

export class ConsignmentMixedShipmentDto {
  @ApiProperty() shipmentId!: string;
  @ApiProperty({ enum: ['mixed_holder', 'mixed_mode'], description: '다른 화주나 다른 출고 방식이 섞인 상자' })
  reason!: 'mixed_holder' | 'mixed_mode';
}

export class ConsignmentWaybillPageDto {
  @ApiProperty({ type: [ConsignmentWaybillRowDto] }) rows!: ConsignmentWaybillRowDto[];
  @ApiProperty({ type: [ConsignmentMixedShipmentDto] }) mixed!: ConsignmentMixedShipmentDto[];
  @ApiProperty({ description: '기간 안 상자 수(섞인 상자 포함)' }) total!: number;
  @ApiProperty() from!: Date;
  @ApiProperty() to!: Date;
  @ApiProperty() limit!: number;
  @ApiProperty() offset!: number;
}
