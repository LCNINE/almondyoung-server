import { ApiProperty, OmitType } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsArray,
  IsDateString,
  IsInt,
  IsObject,
  IsOptional,
  IsUUID,
  Matches,
  Min,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { MatchingPolicyDto } from './upsert-matching.dto';

export class HeldStockLinkDto {
  @ApiProperty({ description: '재고상품 ID' })
  @IsUUID()
  skuId: string;

  @ApiProperty({ description: '구성 수량', minimum: 1 })
  @IsInt()
  @Min(1)
  quantity: number;
}

export class HeldStockPolicyDto extends OmitType(MatchingPolicyDto, ['comingSoonDate'] as const) {
  @ApiProperty({
    description: '출시 예정과 함께 보내는 날짜 (YYYY-MM-DD). 출시 예정이 아니면 400',
    required: false,
    nullable: true,
    example: '2027-01-10',
  })
  @IsOptional()
  @IsDateString({ strict: true })
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  comingSoonDate?: string | null;
}

export class HeldStockExpectedDto {
  @ApiProperty({ description: '화면이 마지막으로 읽은 재고 연결', type: [HeldStockLinkDto], required: false })
  @ValidateIf((_, value) => value !== undefined)
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => HeldStockLinkDto)
  links?: HeldStockLinkDto[];

  @ApiProperty({ description: '화면이 마지막으로 읽은 판매 정책 값', type: HeldStockPolicyDto, required: false })
  @ValidateIf((_, value) => value !== undefined)
  @IsObject()
  @ValidateNested()
  @Type(() => HeldStockPolicyDto)
  policy?: HeldStockPolicyDto;
}

export class HeldStockChangeDto {
  @ApiProperty({ description: '발행할 버전에 든 옵션 ID' })
  @IsUUID()
  variantId: string;

  @ApiProperty({
    description: '바꿀 재고 연결. 빈 배열이면 연결을 지운다',
    type: [HeldStockLinkDto],
    required: false,
  })
  @ValidateIf((_, value) => value !== undefined)
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => HeldStockLinkDto)
  links?: HeldStockLinkDto[];

  @ApiProperty({ description: '바꿀 판매 정책 값', type: HeldStockPolicyDto, required: false })
  @ValidateIf((_, value) => value !== undefined)
  @IsObject()
  @ValidateNested()
  @Type(() => HeldStockPolicyDto)
  policy?: HeldStockPolicyDto;

  @ApiProperty({
    description: '바꾸는 값마다 화면이 마지막으로 읽은 값. 지금 값과 다르면 409',
    type: HeldStockExpectedDto,
  })
  @IsObject()
  @ValidateNested()
  @Type(() => HeldStockExpectedDto)
  expected: HeldStockExpectedDto;
}
