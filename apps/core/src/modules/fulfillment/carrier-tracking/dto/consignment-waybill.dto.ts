import { ApiProperty } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsISO8601,
  IsOptional,
  IsUUID,
  Matches,
} from 'class-validator';
import {
  CONSIGNMENT_HANDOVER_METHODS,
  SAME_ORDER_HANDOVER_LIMIT,
  type ConsignmentHandoverKind,
  type ConsignmentHandoverMethod,
} from '../consignment-handover.judge';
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

  @ApiProperty({
    required: false,
    description:
      'true 면 기간 안에서 다시 확인할 상자(번호가 바뀜·지금 번호 없음·지금 번호 둘 이상)만 — 같은 번호 조건의 섞인 상자는 mixed 로 함께 준다. 없으면 전부',
  })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) => (value === 'true' ? true : value === 'false' ? false : value))
  @IsBoolean()
  needsCheck?: boolean;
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
  @ApiProperty({ description: '택배사 코드' }) carrier!: string;
  @ApiProperty({ description: '택배사 이름' }) carrierName!: string;
  @ApiProperty() trackingNo!: string;
  @ApiProperty() dispatchedAt!: Date;
  @ApiProperty({ type: ConsignmentWaybillNumberDto }) number!: ConsignmentWaybillNumberDto;
  @ApiProperty({ enum: ['scanned', 'unknown'], description: 'unknown = 택배사 접수를 확인하지 못했다' })
  pickup!: 'scanned' | 'unknown';
  @ApiProperty({
    type: Date,
    nullable: true,
    description: '택배사가 마지막으로 답한 시각. null 이면 아직 택배사 답을 받지 못했다',
  })
  carrierAnsweredAt!: Date | null;
}

export class ConsignmentHandoverRecordDto {
  @ApiProperty({ description: '알린 번호를 낸 출고' }) dispatchAttemptId!: string;
  @ApiProperty({ description: '업체에 알린 송장번호' }) trackingNo!: string;
  @ApiProperty({ description: '업체에 알렸다고 기록한 시각' }) handedOverAt!: Date;
  @ApiProperty({ description: '기록한 관리자 계정 id' }) recordedBy!: string;
  @ApiProperty({ enum: CONSIGNMENT_HANDOVER_METHODS, description: '업체에 알린 수단' })
  method!: ConsignmentHandoverMethod;
  @ApiProperty({
    enum: ['handover', 'revoke'],
    description: 'handover = 번호를 알림, revoke = 그 번호가 무효라고 알림',
  })
  kind!: ConsignmentHandoverKind;
}

export class ConsignmentHandoverStateDto {
  @ApiProperty({
    enum: ['undetermined', 'handed_number_invalid', 'not_handed', 'handed', 'correction_needed', 'revoked'],
    description:
      'undetermined = 알릴 번호가 하나로 정해지지 않음, handed_number_invalid = 지금 알릴 번호가 없는데 무효가 된 이 상자 번호를 알림, not_handed = 알린 기록 없음, handed = 지금 번호를 알림, correction_needed = 옛 번호만 알림(정정 필요), revoked = 지금 번호가 없고 알렸던 번호마다 무효라고 알림(택배사 접수 취소와는 별개)',
  })
  state!: 'undetermined' | 'handed_number_invalid' | 'not_handed' | 'handed' | 'correction_needed' | 'revoked';
  @ApiProperty({
    type: ConsignmentHandoverRecordDto,
    required: false,
    description: 'handed 일 때 가장 늦은 기록, revoked 일 때 가장 늦은 무효 알림',
  })
  last?: ConsignmentHandoverRecordDto;
  @ApiProperty({
    type: ConsignmentHandoverRecordDto,
    required: false,
    description: 'correction_needed·handed_number_invalid 일 때 옛 번호의 가장 늦은 기록',
  })
  lastOld?: ConsignmentHandoverRecordDto;
}

export class ConsignmentSameOrderHandoverDto {
  @ApiProperty({ description: '같은 주문이 든 다른 상자' }) shipmentId!: string;
  @ApiProperty({ description: '그 상자 번호로 알린 송장번호' }) trackingNo!: string;
  @ApiProperty() handedOverAt!: Date;
  @ApiProperty({ description: '그 번호가 지금도 어느 상자의 알릴 번호인가. 정정인지 추가 전달인지는 정하지 않는다' })
  numberNowValid!: boolean;
}

export class ConsignmentShipmentSummaryDto {
  @ApiProperty() shipmentId!: string;
  @ApiProperty({ type: [String], description: '이 상자의 송장 라벨에 찍히는 주문번호(라벨과 같은 순서)' })
  orderNos!: string[];
  @ApiProperty({
    type: String,
    nullable: true,
    description: '업체에 알릴 번호를 낸 출고. 하나로 정해지지 않으면 null — 전달 목록에 넣지 않는다',
  })
  handoverDispatchAttemptId!: string | null;
  @ApiProperty({
    enum: ['no_current_number', 'number_changed', 'multiple_current_numbers'],
    nullable: true,
    description:
      'no_current_number = 알릴 현재 번호 없음, number_changed = 옛 번호를 알렸다면 정정 필요, multiple_current_numbers = 현재 번호가 둘 이상',
  })
  attention!: 'no_current_number' | 'number_changed' | 'multiple_current_numbers' | null;
  @ApiProperty({ type: ConsignmentHandoverStateDto, description: '업체에 번호를 알렸다는 기록으로 본 전달 상태' })
  handover!: ConsignmentHandoverStateDto;
  @ApiProperty({
    type: [ConsignmentSameOrderHandoverDto],
    description: '이 상자 주문을 다른 상자 번호로 알린 기록 — (다른 상자, 출고)마다 가장 늦은 한 줄, 알린 시각 순',
  })
  sameOrderHandovers!: ConsignmentSameOrderHandoverDto[];
  @ApiProperty({
    description: `true 면 같은 주문 기록이 ${SAME_ORDER_HANDOVER_LIMIT}건보다 많아 가장 늦은 ${SAME_ORDER_HANDOVER_LIMIT}건만 실었다 — 화면은 «더 있음»을 보인다`,
  })
  sameOrderHandoversTruncated!: boolean;
}

export class ConsignmentMixedShipmentDto {
  @ApiProperty() shipmentId!: string;
  @ApiProperty({ enum: ['mixed_holder', 'mixed_mode'], description: '다른 화주나 다른 출고 방식이 섞인 상자' })
  reason!: 'mixed_holder' | 'mixed_mode';
}

export class ConsignmentWaybillPageDto {
  @ApiProperty({ type: [ConsignmentWaybillRowDto] }) rows!: ConsignmentWaybillRowDto[];
  @ApiProperty({ type: [ConsignmentShipmentSummaryDto], description: '판정한 상자마다 한 줄, 페이지 순서' })
  shipments!: ConsignmentShipmentSummaryDto[];
  @ApiProperty({ type: [ConsignmentMixedShipmentDto] }) mixed!: ConsignmentMixedShipmentDto[];
  @ApiProperty({ description: '조건에 맞는 기간 안 상자 수(섞인 상자 포함)' }) total!: number;
  @ApiProperty() from!: Date;
  @ApiProperty() to!: Date;
  @ApiProperty() limit!: number;
  @ApiProperty() offset!: number;
  @ApiProperty({ description: 'true 면 다시 확인할 상자만 고른 쪽이다' }) needsCheck!: boolean;
}

export class RecordConsignmentHandoverDto {
  @ApiProperty({
    type: [String],
    description: `업체에 알린 번호를 낸 출고(조회 응답의 handoverDispatchAttemptId). 1~${MAX_PAGE_LIMIT}개`,
  })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_PAGE_LIMIT)
  @IsUUID('all', { each: true })
  dispatchAttemptIds!: string[];

  @ApiProperty({ enum: CONSIGNMENT_HANDOVER_METHODS, description: '업체에 알린 수단 — 반드시 고른다' })
  @IsIn(CONSIGNMENT_HANDOVER_METHODS)
  method!: ConsignmentHandoverMethod;
}

export class RecordConsignmentRevocationDto {
  @ApiProperty({
    type: [String],
    description: `알렸던 번호가 무효라고 알린 상자(지금 알릴 번호가 없는 상자). 1~${MAX_PAGE_LIMIT}개`,
  })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_PAGE_LIMIT)
  @IsUUID('all', { each: true })
  shipmentIds!: string[];

  @ApiProperty({ enum: CONSIGNMENT_HANDOVER_METHODS, description: '업체에 알린 수단 — 반드시 고른다' })
  @IsIn(CONSIGNMENT_HANDOVER_METHODS)
  method!: ConsignmentHandoverMethod;
}

export class ConsignmentPreviousHandoverDto {
  @ApiProperty() dispatchAttemptId!: string;
  @ApiProperty({ description: '같은 번호를 앞서 기록한 관리자 계정 id' }) recordedBy!: string;
  @ApiProperty({ description: 'ISO 시각' }) handedOverAt!: string;
}

export class ConsignmentHandoverResultDto {
  @ApiProperty({ description: '남긴 기록 수' }) recorded!: number;
  @ApiProperty({ description: '기록 시각(ISO)' }) handedOverAt!: string;
  @ApiProperty({
    type: [ConsignmentPreviousHandoverDto],
    description: '같은 번호를 앞서 기록한 사람마다 가장 늦은 기록',
  })
  previouslyRecorded!: ConsignmentPreviousHandoverDto[];
}

export class ConsignmentPreviousRevocationDto {
  @ApiProperty() shipmentId!: string;
  @ApiProperty() dispatchAttemptId!: string;
  @ApiProperty({ description: '무효 알림을 먼저 남긴 관리자 계정 id' }) recordedBy!: string;
  @ApiProperty({ description: 'ISO 시각' }) handedOverAt!: string;
  @ApiProperty({ enum: CONSIGNMENT_HANDOVER_METHODS }) method!: ConsignmentHandoverMethod;
}

export class ConsignmentRevocationResultDto {
  @ApiProperty({ description: '새로 남긴 무효 알림 수. 다른 담당자가 이미 남긴 상자는 세지 않는다' }) revoked!: number;
  @ApiProperty({ description: '기록 시각(ISO)' }) revokedAt!: string;
  @ApiProperty({
    type: [ConsignmentPreviousRevocationDto],
    description: '이미 무효 알림이 있던 상자의 가장 늦은 기록',
  })
  previouslyRevoked!: ConsignmentPreviousRevocationDto[];
}
