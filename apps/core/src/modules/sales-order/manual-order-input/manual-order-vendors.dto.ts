import { ApiProperty, ApiPropertyOptional, PartialType } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsDefined,
  IsIn,
  IsInt,
  IsNumber,
  IsObject,
  IsString,
  IsUUID,
  Length,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateBy,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import {
  MANUAL_ORDER_VENDOR_SITES,
  ORDER_COLUMNS,
  type ManualOrderColumnMapping,
  type ManualOrderVendorSite,
} from './manual-order-input.types';

const EXCEL_COLUMN = /^[A-Z]{1,2}$/;
const MAX_INT = 2_147_483_647;
const MAX_PRODUCT_MATCHES = 1000;
const MAX_ORDER_NOS = 1000;
const SITE_URL = /^(?:https?:\/\/\S+)?$/i;

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);
const ifPresent = ValidateIf((_, value) => value !== undefined);

// 전역 파이프는 모르는 키를 조용히 지운다. 잘못 보낸 열 설정은 지우지 않고 거절한다
const OnlyOrderColumns = ValidateBy({
  name: 'onlyOrderColumns',
  validator: {
    validate: (value: unknown) =>
      typeof value === 'object' &&
      value !== null &&
      Object.keys(value).every((key) => ORDER_COLUMNS.some((column) => column === key)),
    defaultMessage: () => '알 수 없는 열 항목이 있습니다.',
  },
});

export class ManualOrderColumnsDto {
  @ApiProperty({ example: 'A' }) @Matches(EXCEL_COLUMN) orderNo: string;
  @ApiProperty() @Matches(EXCEL_COLUMN) recipientName: string;
  @ApiProperty() @Matches(EXCEL_COLUMN) recipientPhone: string;
  @ApiProperty() @Matches(EXCEL_COLUMN) postalCode: string;
  @ApiProperty() @Matches(EXCEL_COLUMN) roadAddress: string;
  @ApiProperty() @Matches(EXCEL_COLUMN) productName: string;
  @ApiProperty() @Matches(EXCEL_COLUMN) quantity: string;
  @ApiPropertyOptional() @ifPresent @Matches(EXCEL_COLUMN) detailAddress?: string;
  @ApiPropertyOptional() @ifPresent @Matches(EXCEL_COLUMN) deliveryNote?: string;
  @ApiPropertyOptional() @ifPresent @Matches(EXCEL_COLUMN) optionName?: string;
  @ApiPropertyOptional() @ifPresent @Matches(EXCEL_COLUMN) amount?: string;
  @ApiPropertyOptional() @ifPresent @Matches(EXCEL_COLUMN) buyerName?: string;
  @ApiPropertyOptional() @ifPresent @Matches(EXCEL_COLUMN) buyerPhone?: string;
  @ApiPropertyOptional() @ifPresent @Matches(EXCEL_COLUMN) orderDate?: string;
}

export class ManualOrderColumnMappingDto implements ManualOrderColumnMapping {
  @ApiProperty({ description: '제목 줄 번호. 제목 줄이 없으면 0' })
  @IsInt()
  @Min(0)
  @Max(1000)
  headerRow: number;

  @ApiProperty({ type: ManualOrderColumnsDto })
  @IsDefined()
  @IsObject()
  @OnlyOrderColumns
  @ValidateNested()
  @Type(() => ManualOrderColumnsDto)
  columns: ManualOrderColumnsDto;
}

export class CreateManualOrderVendorDto {
  @ApiProperty({ minLength: 1, maxLength: 100 })
  @Transform(trim)
  @IsString()
  @Length(1, 100)
  name: string;

  @ApiPropertyOptional({ type: String, nullable: true, description: '판매처 분류. 미분류는 null' })
  @ValidateIf((_, value) => value !== undefined && value !== null)
  @IsUUID()
  categoryId?: string | null;

  @ApiPropertyOptional({ enum: MANUAL_ORDER_VENDOR_SITES, default: 'etc' })
  @ifPresent
  @IsIn(MANUAL_ORDER_VENDOR_SITES)
  site?: ManualOrderVendorSite;

  @ApiPropertyOptional({ maxLength: 500, description: '바로가기 주소. 비우면 사이트 기본 주소' })
  @ifPresent
  @Transform(trim)
  @IsString()
  @MaxLength(500)
  @Matches(SITE_URL, { message: '주소는 http:// 또는 https:// 로 시작해야 합니다.' })
  siteUrl?: string;

  @ApiPropertyOptional({ maxLength: 50, description: '자체판매처코드' })
  @ifPresent
  @Transform(trim)
  @IsString()
  @MaxLength(50)
  code?: string;

  @ApiPropertyOptional({ default: 0, description: '수수료율(%)' })
  @ifPresent
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(100)
  feeRate?: number;

  @ApiPropertyOptional({ maxLength: 100, description: '판매처 로그인 아이디' })
  @ifPresent
  @Transform(trim)
  @IsString()
  @MaxLength(100)
  loginId?: string;

  @ApiPropertyOptional({ maxLength: 2000 })
  @ifPresent
  @Transform(trim)
  @IsString()
  @MaxLength(2000)
  memo?: string;

  @ApiPropertyOptional({ default: 0 })
  @ifPresent
  @IsInt()
  @Min(0)
  @Max(MAX_INT)
  sortOrder?: number;

  @ApiPropertyOptional({ default: true })
  @ifPresent
  @IsBoolean()
  isActive?: boolean;
}

export class UpdateManualOrderVendorDto extends PartialType(CreateManualOrderVendorDto, {
  skipNullProperties: false,
}) {}

export class ManualOrderVendorDto {
  @ApiProperty() id: string;
  @ApiProperty() name: string;
  @ApiProperty({ type: String, nullable: true }) categoryId: string | null;
  @ApiProperty({ enum: MANUAL_ORDER_VENDOR_SITES }) site: ManualOrderVendorSite;
  @ApiProperty() siteUrl: string;
  @ApiProperty() code: string;
  @ApiProperty() feeRate: number;
  @ApiProperty() loginId: string;
  @ApiProperty() memo: string;
  @ApiProperty({ type: ManualOrderColumnMappingDto, nullable: true }) columnMapping: ManualOrderColumnMapping | null;
  @ApiProperty() sortOrder: number;
  @ApiProperty() isActive: boolean;
  @ApiProperty() createdAt: Date;
  @ApiProperty() updatedAt: Date;
}

export class ManualOrderVendorListDto {
  @ApiProperty({ type: [ManualOrderVendorDto] }) data: ManualOrderVendorDto[];
}

export class ManualOrderProductSourceDto {
  @ApiProperty({ maxLength: 255 })
  @Transform(trim)
  @IsString()
  @Length(1, 255)
  sourceName: string;

  @ApiPropertyOptional({ maxLength: 255, default: '' })
  @Transform(trim)
  @IsString()
  @MaxLength(255)
  sourceOption: string = '';
}

export class ManualOrderProductMatchInputDto extends ManualOrderProductSourceDto {
  @ApiProperty()
  @IsUUID()
  variantId: string;
}

export class LookupManualOrderProductMatchesDto {
  @ApiProperty({ type: [ManualOrderProductSourceDto], maxItems: MAX_PRODUCT_MATCHES })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_PRODUCT_MATCHES)
  @ValidateNested({ each: true })
  @Type(() => ManualOrderProductSourceDto)
  items: ManualOrderProductSourceDto[];
}

export class UpsertManualOrderProductMatchesDto {
  @ApiProperty({ type: [ManualOrderProductMatchInputDto], maxItems: MAX_PRODUCT_MATCHES })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_PRODUCT_MATCHES)
  @ValidateNested({ each: true })
  @Type(() => ManualOrderProductMatchInputDto)
  items: ManualOrderProductMatchInputDto[];
}

export class ManualOrderProductMatchDto {
  @ApiProperty() sourceName: string;
  @ApiProperty() sourceOption: string;
  @ApiProperty({ type: String, nullable: true, description: '저장된 매칭이 없으면 null' }) variantId: string | null;
}

export class ManualOrderProductMatchListDto {
  @ApiProperty({ type: [ManualOrderProductMatchDto], description: '요청한 순서 그대로' })
  data: ManualOrderProductMatchDto[];
}

export class LookupManualOrderNosDto {
  @ApiProperty({ type: [String], maxItems: MAX_ORDER_NOS })
  @Transform(({ value }) => (Array.isArray(value) ? value.map((item) => trim({ value: item })) : value))
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_ORDER_NOS)
  @IsString({ each: true })
  @Length(1, 64, { each: true })
  orderNos: string[];
}

export class ManualOrderNoListDto {
  @ApiProperty({ type: [String], description: '이 판매처에 이미 저장된 주문번호' }) data: string[];
}
