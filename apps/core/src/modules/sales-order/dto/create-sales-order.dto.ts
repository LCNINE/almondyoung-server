import { ApiProperty } from '@nestjs/swagger';
import {
  IsUUID,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsIn,
  IsBoolean,
  IsArray,
  IsNumber,
  Min,
  ValidateNested,
  ArrayMinSize,
  IsDateString,
} from 'class-validator';
import { Type } from 'class-transformer';
import { CustomerDto } from './customer.dto';
import { AddressDto } from './address.dto';

export class CreateSalesOrderLineDto {
  @ApiProperty({ description: '채널 주문 라인 ID', required: false })
  @IsString()
  @IsNotEmpty()
  @IsOptional()
  channelOrderItemId?: string;

  @ApiProperty({ description: '채널 상품/옵션 ID', required: false })
  @IsString()
  @IsNotEmpty()
  @IsOptional()
  channelProductId?: string;

  @ApiProperty({ description: 'Product variant ID' })
  @IsUUID()
  @IsNotEmpty()
  variantId: string;

  @ApiProperty({ description: '아몬드템플릿 시안 ID (인쇄 발주 대상 라인)', required: false })
  @IsUUID()
  @IsOptional()
  almondDesignId?: string;

  @ApiProperty({ description: '고객이 올린 인쇄 파일 ID (file-service, 인쇄 발주 대상 라인)', required: false })
  @IsUUID()
  @IsOptional()
  printFileId?: string;

  @ApiProperty({ description: '선택 옵션 묶음의 주 상품 줄 키', required: false })
  @IsUUID()
  @IsOptional()
  addonGroupKey?: string;

  @ApiProperty({ description: '선택 옵션 줄이 딸린 묶음 키', required: false })
  @IsUUID()
  @IsOptional()
  addonOfKey?: string;

  @ApiProperty({ description: '상품명', required: false })
  @IsString()
  @IsOptional()
  productName?: string;

  @ApiProperty({ description: '수량', minimum: 1 })
  @IsNumber()
  @Min(1)
  quantity: number;

  @ApiProperty({ description: '단가', required: false })
  @IsNumber()
  @IsOptional()
  unitPrice?: number;

  @ApiProperty({ description: '총 가격', required: false })
  @IsNumber()
  @IsOptional()
  totalPrice?: number;

  @ApiProperty({ description: "이행 종류 ('physical' | 'digital')", required: false, enum: ['physical', 'digital'] })
  @IsIn(['physical', 'digital'])
  @IsOptional()
  fulfillmentKind?: 'physical' | 'digital';

  @ApiProperty({ description: '배송 필요 여부', required: false })
  @IsBoolean()
  @IsOptional()
  requiresShipping?: boolean;
}

export class CreateSalesOrderDto {
  @ApiProperty({ description: '채널 주문 ID' })
  @IsString()
  @IsNotEmpty()
  channelOrderId: string;

  @ApiProperty({ description: '판매 채널' })
  @IsString()
  @IsNotEmpty()
  salesChannel: string;

  @ApiProperty({ description: '고객에게 보여주는 주문번호 (Medusa display_id 등)', required: false })
  @IsString()
  @IsOptional()
  displayOrderNo?: string;

  @ApiProperty({ description: '고객 정보', type: CustomerDto, required: false })
  @ValidateNested()
  @Type(() => CustomerDto)
  @IsOptional()
  customer?: CustomerDto;

  @ApiProperty({ description: '배송지', type: AddressDto })
  @ValidateNested()
  @Type(() => AddressDto)
  shippingAddress: AddressDto;

  @ApiProperty({ description: '배송지 해시', required: false })
  @IsString()
  @IsOptional()
  shippingAddressHash?: string;

  @ApiProperty({ description: '공동현관 출입 비밀번호 (송장 발행 전용)', required: false })
  @IsString()
  @IsOptional()
  entrancePassword?: string;

  @ApiProperty({ description: '총 주문 금액', required: false })
  @IsNumber()
  @IsOptional()
  totalAmount?: number;

  @ApiProperty({ description: '배송비', required: false, default: 0 })
  @IsNumber()
  @IsOptional()
  shippingFee?: number;

  @ApiProperty({ description: '합배송 그룹 ID', required: false })
  @IsString()
  @IsOptional()
  mergeGroupId?: string;

  @ApiProperty({ description: '주문 일시', required: false, type: String, format: 'date-time' })
  @IsDateString()
  @IsOptional()
  orderDate?: string;

  @ApiProperty({ description: '주문 라인 목록', type: [CreateSalesOrderLineDto], minItems: 1 })
  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => CreateSalesOrderLineDto)
  lines: CreateSalesOrderLineDto[];

  @ApiProperty({ description: '주문 메모', required: false })
  @IsString()
  @IsOptional()
  memo?: string;

  @ApiProperty({ description: 'Wallet 결제 인텐트 ID. Medusa 채널 주문만 해당. 취소 시 자동 환불에 사용됨.', required: false })
  @IsString()
  @IsOptional()
  walletIntentId?: string;

  @ApiProperty({ description: '수기 주문 판매처. 있으면 같은 주문번호를 판매처마다 따로 쓴다', required: false })
  @IsUUID()
  @IsOptional()
  manualVendorId?: string;

  @ApiProperty({ description: '수기 주문을 저장한 입력 차수. 판매처가 같아야 한다', required: false })
  @IsUUID()
  @IsOptional()
  manualInputBatchId?: string;
}
