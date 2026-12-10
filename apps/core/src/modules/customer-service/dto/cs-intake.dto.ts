import { ApiHideProperty, ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsEmpty, IsIn, IsOptional, IsString, IsUUID, MaxLength, ValidateNested } from 'class-validator';
import type { CsCasePriority, CsCaseSourceChannel, CsIntakeKind } from '../schema/customer-service.schema';

/** 주문의 고객과 접수 담당자는 서버가 결속한다. 일반 사례 생성 DTO를 그대로 받지 않는다. */
export class CsIntakeCaseDto {
  @ApiProperty()
  @IsString()
  @MaxLength(255)
  subject: string;

  @ApiProperty({ required: false })
  @IsString()
  @IsOptional()
  description?: string;

  @ApiProperty({ enum: ['low', 'normal', 'high', 'urgent'], required: false })
  @IsIn(['low', 'normal', 'high', 'urgent'])
  @IsOptional()
  priority?: CsCasePriority;

  @ApiProperty({ enum: ['kakao', 'web_messenger', 'manual'], required: false })
  @IsIn(['kakao', 'web_messenger', 'manual'])
  @IsOptional()
  sourceChannel?: CsCaseSourceChannel;

  @ApiProperty({ required: false })
  @IsString()
  @MaxLength(255)
  @IsOptional()
  externalThreadRef?: string;

  @ApiHideProperty()
  @IsEmpty()
  customerId?: string | null;

  @ApiHideProperty()
  @IsEmpty()
  customerName?: string | null;

  @ApiHideProperty()
  @IsEmpty()
  assignedTo?: string | null;

  @ApiHideProperty()
  @IsEmpty()
  metadata?: Record<string, unknown> | null;
}

export class CsIntakeCommandDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  intakeId: string;

  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  salesOrderId: string;

  @ApiProperty({ enum: ['create', 'link_existing'] })
  @IsIn(['create', 'link_existing'])
  kind: CsIntakeKind;

  @ApiProperty({ type: CsIntakeCaseDto, required: false })
  @IsOptional()
  @ValidateNested()
  @Type(() => CsIntakeCaseDto)
  case?: CsIntakeCaseDto;

  @ApiProperty({ format: 'uuid', required: false })
  @IsUUID()
  @IsOptional()
  existingCaseId?: string;
}

export class CreateCsIntakeDto extends CsIntakeCommandDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  idempotencyKey: string;
}

export class CsIntakeOutcomeQueryDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  intakeId: string;
}

export class CsIntakeRecentQueryDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  salesOrderId: string;
}
