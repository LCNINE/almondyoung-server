import { ApiProperty, ApiPropertyOptional, OmitType } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsDefined,
  IsIn,
  IsInt,
  IsObject,
  IsOptional,
  IsUUID,
  Min,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { orderStatusEnum, salesChannelEnum } from '../schema/sales-order.schema';
import {
  ORDER_KEYWORD_TYPES,
  ORDER_LIST_SORTS,
  ORDER_TYPE_GROUPS,
  SalesOrderFilterDto,
} from '../dto/sales-order-filter.dto';
import { SALES_ORDER_EXPORT_PAGE_SIZE } from './sales-order-export.types';
import {
  PREPARATION_KINDS,
  PREPARATION_ROWS,
  type PreparationKind,
  type PreparationRow,
} from '../../fulfillment/outbound-preparation/preparation-filter';

export class SalesOrderExportFilterDto extends OmitType(SalesOrderFilterDto, [
  'limit',
  'offset',
  'unshippedOnly',
  'missingWaybillOnly',
  'csExactOrderNoFirst',
] as const) {}

export class CreateSalesOrderExportDto {
  @ApiProperty({ enum: ['filter', 'selected'] })
  @IsIn(['filter', 'selected'])
  scope: 'filter' | 'selected';

  @ApiPropertyOptional({ type: [String], description: "scope='selected' 일 때 1~100개" })
  @ValidateIf((dto: CreateSalesOrderExportDto) => dto.scope === 'selected')
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(100)
  @IsUUID('all', { each: true })
  salesOrderIds?: string[];

  @ApiPropertyOptional({ type: [String], description: "scope='selected' 에서 고른 줄. 없으면 주문의 모든 줄" })
  @ValidateIf((dto: CreateSalesOrderExportDto) => dto.scope === 'selected' && dto.salesOrderLineIds !== undefined)
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(5000)
  @IsUUID('all', { each: true })
  salesOrderLineIds?: string[];

  @ApiPropertyOptional({ type: SalesOrderExportFilterDto, description: "scope='filter' 일 때 목록과 같은 조건" })
  @ValidateIf((dto: CreateSalesOrderExportDto) => dto.scope === 'filter')
  @IsDefined()
  @IsObject()
  @ValidateNested()
  @Type(() => SalesOrderExportFilterDto)
  filter?: SalesOrderExportFilterDto;
}

export class SalesOrderExportCreatedDto {
  @ApiProperty() id: string;
  @ApiProperty() orderCount: number;
  @ApiProperty({ example: SALES_ORDER_EXPORT_PAGE_SIZE }) pageSize: number;
}

export class SalesOrderExportStoredFilterDto {
  @ApiPropertyOptional() startDate?: string;
  @ApiPropertyOptional() endDate?: string;
  @ApiPropertyOptional({ enum: salesChannelEnum.enumValues }) channel?: (typeof salesChannelEnum.enumValues)[number];
  @ApiPropertyOptional({ enum: salesChannelEnum.enumValues, isArray: true })
  channels?: (typeof salesChannelEnum.enumValues)[number][];
  @ApiPropertyOptional() manualVendorId?: string;
  @ApiPropertyOptional() manualInputBatchId?: string;
  @ApiPropertyOptional() preparationWarehouseId?: string;
  @ApiPropertyOptional({ enum: PREPARATION_ROWS }) preparationRow?: PreparationRow;
  @ApiPropertyOptional() preparationOrderedFrom?: string;
  @ApiPropertyOptional() preparationOrderedTo?: string;
  @ApiPropertyOptional({ enum: salesChannelEnum.enumValues, isArray: true })
  preparationChannels?: (typeof salesChannelEnum.enumValues)[number][];
  @ApiPropertyOptional({ type: [String] }) preparationHolders?: string[];
  @ApiPropertyOptional({ enum: PREPARATION_KINDS }) preparationKind?: PreparationKind;
  @ApiPropertyOptional({ type: [String] }) preparationShipmentIds?: string[];
  @ApiPropertyOptional({ enum: orderStatusEnum.enumValues }) status?: (typeof orderStatusEnum.enumValues)[number];
  @ApiPropertyOptional({ enum: ORDER_TYPE_GROUPS }) typeGroup?: (typeof ORDER_TYPE_GROUPS)[number];
  @ApiPropertyOptional() excludeTerminal?: boolean;
  @ApiPropertyOptional() refundIssueOnly?: boolean;
  @ApiPropertyOptional() directAwaitingInvoice?: boolean;
  @ApiPropertyOptional({ enum: ORDER_LIST_SORTS }) sort?: (typeof ORDER_LIST_SORTS)[number];
  @ApiPropertyOptional({ enum: ORDER_KEYWORD_TYPES }) keywordType?: (typeof ORDER_KEYWORD_TYPES)[number];
}

export class SalesOrderExportSummaryDto {
  @ApiProperty() id: string;
  @ApiProperty({ enum: ['filter', 'selected'] }) scope: 'filter' | 'selected';
  @ApiProperty({ type: SalesOrderExportStoredFilterDto }) filter: SalesOrderExportStoredFilterDto;
  @ApiProperty() orderCount: number;
  @ApiProperty({ enum: ['ready', 'downloaded'] }) status: 'ready' | 'downloaded';
  @ApiProperty() createdAt: string;
  @ApiProperty({ type: String, nullable: true }) downloadedAt: string | null;
}

export class SalesOrderExportListDto {
  @ApiProperty({ type: [SalesOrderExportSummaryDto] }) data: SalesOrderExportSummaryDto[];
}

export class SalesOrderExportRowsQueryDto {
  @ApiPropertyOptional({ default: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number = 1;
}

export class SalesOrderExportRowDto {
  @ApiProperty() salesOrderId: string;
  @ApiProperty() salesOrderLineId: string;
  @ApiProperty() orderDate: string;
  @ApiProperty({ enum: salesChannelEnum.enumValues }) salesChannel: (typeof salesChannelEnum.enumValues)[number];
  @ApiProperty() orderNo: string;
  @ApiProperty() channelOrderId: string;
  @ApiProperty({ type: String, nullable: true }) displayOrderNo: string | null;
  @ApiProperty({ enum: orderStatusEnum.enumValues }) status: (typeof orderStatusEnum.enumValues)[number];
  @ApiProperty() shipmentPhase: string;
  @ApiProperty({ type: String, nullable: true }) customerName: string | null;
  @ApiProperty() recipientName: string;
  @ApiProperty() phone: string;
  @ApiProperty() postalCode: string;
  @ApiProperty() roadAddress: string;
  @ApiProperty() detailAddress: string;
  @ApiProperty() deliveryNote: string;
  @ApiProperty() productName: string;
  @ApiProperty() variantId: string;
  @ApiProperty() quantity: number;
  @ApiProperty({ type: Number, nullable: true }) unitPrice: number | null;
  @ApiProperty({ type: Number, nullable: true }) totalPrice: number | null;
  @ApiProperty({ type: Number, nullable: true }) orderTotalAmount: number | null;
  @ApiProperty() shippingFee: number;
  @ApiProperty({ type: String, nullable: true }) memo: string | null;
  @ApiProperty() trackingNos: string;
  @ApiProperty() carrier: string;
}

export class SalesOrderExportRowsDto {
  @ApiProperty() page: number;
  @ApiProperty() totalPages: number;
  @ApiProperty({ type: [SalesOrderExportRowDto] }) rows: SalesOrderExportRowDto[];
}
