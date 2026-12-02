import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsDateString, IsIn, IsInt, IsOptional, IsString, IsUUID, Length, Matches, Max, Min } from 'class-validator';
import { salesChannelEnum } from '../schema/sales-order.schema';

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

type SalesChannel = (typeof salesChannelEnum.enumValues)[number];

export const ORDER_INPUT_ROUND_KINDS = ['excel', 'channel', 'direct'] as const;
export type OrderInputRoundKind = (typeof ORDER_INPUT_ROUND_KINDS)[number];

export class CreateManualOrderInputBatchDto {
  @ApiProperty()
  @IsUUID()
  vendorId: string;

  @ApiProperty({ minLength: 1, maxLength: 255 })
  @Transform(({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @Length(1, 255)
  fileName: string;

  @ApiProperty({ description: '파일에서 이미 있는 주문을 뺀 주문 수' })
  @IsInt()
  @Min(0)
  @Max(1_000_000)
  totalCount: number;
}

export class ManualOrderInputBatchDto {
  @ApiProperty() id: string;
  @ApiProperty() vendorId: string;
  @ApiProperty() fileName: string;
  @ApiProperty() totalCount: number;
  @ApiProperty() createdBy: string;
  @ApiProperty() createdAt: Date;
}

export class OrderInputRoundsQueryDto {
  @ApiProperty({ description: '입력일 (KST, YYYY-MM-DD)' })
  @Matches(DATE_ONLY)
  @IsDateString({ strict: true })
  date: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  vendorId?: string;

  @ApiPropertyOptional({ enum: salesChannelEnum.enumValues })
  @IsOptional()
  @IsIn(salesChannelEnum.enumValues)
  channel?: SalesChannel;
}

export class OrderInputSummaryQueryDto {
  @ApiProperty({ description: '주문일 (KST, YYYY-MM-DD)' })
  @Matches(DATE_ONLY)
  @IsDateString({ strict: true })
  date: string;
}

export class OrderInputCountDto {
  @ApiProperty() orderCount: number;
  @ApiProperty() amount: number;
}

export class OrderInputRoundDto extends OrderInputCountDto {
  @ApiProperty({ description: '그날 전체에서 센 차수. 조건으로 걸러도 번호는 그대로다' }) round: number;
  @ApiProperty({ enum: ORDER_INPUT_ROUND_KINDS, description: 'excel 파일, channel 자동 채널, direct 직접 입력' })
  kind: OrderInputRoundKind;
  @ApiProperty({ description: '파일은 차수를 만든 시각, 나머지는 그 시간대 첫 주문이 들어온 시각' }) at: Date;
  @ApiProperty({ enum: salesChannelEnum.enumValues }) channel: SalesChannel;
  @ApiProperty({ type: String, nullable: true }) vendorId: string | null;
  @ApiProperty({ type: String, nullable: true }) vendorName: string | null;
  @ApiProperty({ type: String, nullable: true }) batchId: string | null;
  @ApiProperty({ type: String, nullable: true }) fileName: string | null;
  @ApiProperty({ type: Number, nullable: true, description: '파일에서 이미 있는 주문을 뺀 주문 수. 파일 차수만' })
  totalCount: number | null;
  @ApiProperty({ type: String, nullable: true, description: '작업자 id. 파일 차수만' }) createdBy: string | null;
}

export class OrderInputRoundsDto {
  @ApiProperty() date: string;
  @ApiProperty({ type: [OrderInputRoundDto] }) rounds: OrderInputRoundDto[];
}

export class OrderInputChannelCountDto extends OrderInputCountDto {
  @ApiProperty({ enum: ['medusa', 'naver', 'coupang'] }) channel: 'medusa' | 'naver' | 'coupang';
}

export class OrderInputVendorCountDto extends OrderInputCountDto {
  @ApiProperty() vendorId: string;
  @ApiProperty() name: string;
  @ApiProperty({ description: '비활성 판매처는 그날 주문이 있을 때만 나온다' }) isActive: boolean;
}

export class OrderInputSummaryDto {
  @ApiProperty() date: string;
  @ApiProperty({ type: [OrderInputChannelCountDto] }) channels: OrderInputChannelCountDto[];
  @ApiProperty({ type: [OrderInputVendorCountDto] }) vendors: OrderInputVendorCountDto[];
  @ApiProperty({ type: OrderInputCountDto, description: '판매처를 고르지 않은 수기 주문' })
  unassigned: OrderInputCountDto;
  @ApiProperty({ type: OrderInputCountDto }) total: OrderInputCountDto;
}
