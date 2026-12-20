import { ApiProperty } from '@nestjs/swagger';
import { IsIn, IsOptional, IsString, IsUUID, Matches, MaxLength, MinLength } from 'class-validator';
import {
  CS_CONTACT_REASONS,
  type CsCasePriority,
  type CsCaseSourceChannel,
  type CsContactReason,
} from '../schema/customer-service.schema';

export class CreateCsIntakeDto {
  @ApiProperty({ description: '화면에서 발급하고 재시도 때 보존하는 접수 ID' })
  @IsUUID()
  intakeId: string;

  @ApiProperty({ description: '상담 대상 주문 ID' })
  @IsUUID()
  salesOrderId: string;

  @ApiProperty({ enum: ['open', 'closed'], description: '접수 시 최초 처리 상태' })
  @IsIn(['open', 'closed'])
  initialStatus: 'open' | 'closed';

  @ApiProperty({ description: '상담 제목' })
  @IsString()
  @MinLength(1)
  @Matches(/\S/, { message: '상담 제목을 입력해 주세요.' })
  @MaxLength(255)
  subject: string;

  @ApiProperty({
    enum: CS_CONTACT_REASONS,
    required: false,
    description: '문의 사유. 첫 배포에서는 옛 화면 호환을 위해 생략 가능',
  })
  @IsIn(CS_CONTACT_REASONS)
  @IsOptional()
  contactReason?: CsContactReason;

  @ApiProperty({ description: '처리 내용', required: false })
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
}
