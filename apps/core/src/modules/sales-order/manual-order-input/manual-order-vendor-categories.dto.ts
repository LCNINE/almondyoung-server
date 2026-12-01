import { ApiProperty } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsString, Length } from 'class-validator';

export class SaveManualOrderVendorCategoryDto {
  @ApiProperty({ minLength: 1, maxLength: 50 })
  @Transform(({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @Length(1, 50)
  name: string;
}

export class ManualOrderVendorCategoryDto {
  @ApiProperty() id: string;
  @ApiProperty() name: string;
  @ApiProperty({ description: '이 분류에 든 판매처 수 (비활성 포함)' }) vendorCount: number;
}

export class ManualOrderVendorCategoryListDto {
  @ApiProperty({ type: [ManualOrderVendorCategoryDto] }) data: ManualOrderVendorCategoryDto[];
}
