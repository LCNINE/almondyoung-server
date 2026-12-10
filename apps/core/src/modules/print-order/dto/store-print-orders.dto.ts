import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsString, IsUUID, MaxLength } from 'class-validator';
import type { CustomerPrintProgressStatus } from '../services/customer-print-progress.reader';

export class ReuploadPrintFileDto {
  @ApiProperty({ description: '고객이 새로 올린 인쇄 파일 ID (file-service customer-print-file)' })
  @IsUUID()
  fileId!: string;
}

export class CustomerFileRejectionDto {
  @ApiProperty() salesOrderLineId!: string;
  @ApiProperty({ description: '채널(Medusa) 주문 ID' }) channelOrderId!: string;
  @ApiProperty({ description: '채널(Medusa) 주문 줄 ID', nullable: true, type: String }) channelOrderItemId!:
    | string
    | null;
  @ApiProperty() productName!: string;
  @ApiProperty() rejectedAt!: Date;
  @ApiProperty({ description: '와우프레스 작업상태 코드', nullable: true, type: Number }) jobstat!: number | null;
  @ApiProperty({ description: '다시 올릴 때 받는 확장자', type: [String] }) acceptedExtensions!: string[];
}

export class PrintProgressQueryDto {
  @ApiProperty({ description: '채널(Medusa) 주문 줄 ID, 쉼표로 여럿', type: String, example: 'ordli_1,ordli_2' })
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.split(',').filter((part) => part.length > 0) : value,
  )
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(100)
  @IsString({ each: true })
  @MaxLength(64, { each: true })
  lineIds!: string[];
}

export class CustomerPrintProgressDto {
  @ApiProperty() salesOrderLineId!: string;
  @ApiProperty({ description: '채널(Medusa) 주문 줄 ID', nullable: true, type: String }) channelOrderItemId!:
    | string
    | null;
  @ApiProperty({ enum: ['received', 'in_production', 'shipped', 'delivered'] })
  status!: CustomerPrintProgressStatus;
  @ApiPropertyOptional({ description: '출고 뒤 송장 번호' }) trackingNumber?: string;
}
