import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, IsString, IsUUID, Matches, Max, Min } from 'class-validator';
import { CS_CONTACT_REASONS } from '../schema/customer-service.schema';
import { CsCaseSummaryResponseDto } from './cs-case-response.dto';

export class SearchCsCasesQueryDto {
  @ApiPropertyOptional({ description: '시작 날짜 (한국 시간, YYYY-MM-DD)' })
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  from?: string;

  @ApiPropertyOptional({ description: '마지막 날짜 (한국 시간, YYYY-MM-DD)' })
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  to?: string;

  @ApiPropertyOptional({ description: '기록한 작업자 ID' })
  @IsOptional()
  @IsUUID()
  createdBy?: string;

  @ApiPropertyOptional({ enum: [...CS_CONTACT_REASONS, 'unclassified'] })
  @IsOptional()
  @IsIn([...CS_CONTACT_REASONS, 'unclassified'])
  contactReason?: (typeof CS_CONTACT_REASONS)[number] | 'unclassified';

  @ApiPropertyOptional({ enum: ['open', 'pending', 'closed'] })
  @IsOptional()
  @IsIn(['open', 'pending', 'closed'])
  status?: 'open' | 'pending' | 'closed';

  @ApiPropertyOptional({ description: '다음 쪽 커서. 보낼 때 from과 to 날짜를 함께 지정해야 합니다.' })
  @IsOptional()
  @IsString()
  @Matches(/^[A-Za-z0-9_-]+$/)
  cursor?: string;

  @ApiPropertyOptional({ minimum: 1, maximum: 50, default: 50 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(50)
  limit?: number;
}

export class CsCaseLinkedOrderDto {
  @ApiProperty()
  id: string;

  @ApiProperty()
  orderNo: string;
}

export class CsCaseSearchRowDto extends CsCaseSummaryResponseDto {
  @ApiProperty({ type: [CsCaseLinkedOrderDto] })
  linkedOrders: CsCaseLinkedOrderDto[];
}

export class SearchCsCasesResponseDto {
  @ApiProperty({ type: [CsCaseSearchRowDto] })
  data: CsCaseSearchRowDto[];

  @ApiProperty()
  total: number;

  @ApiProperty({ nullable: true })
  nextCursor: string | null;

  @ApiProperty({ type: [String], description: '선택 기간에 사례를 기록한 작업자 ID' })
  createdByOptions: string[];

  @ApiProperty({ description: '주문 읽기 권한이 있어 연결 주문을 볼 수 있는지' })
  orderLinksAvailable: boolean;
}
