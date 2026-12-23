import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsInt, IsObject, IsOptional, IsUUID, Min, ValidateNested } from 'class-validator';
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

export class HeldStockExpectedDto {
  @ApiProperty({ description: '화면이 마지막으로 읽은 재고 연결', type: [HeldStockLinkDto], required: false })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => HeldStockLinkDto)
  links?: HeldStockLinkDto[];

  @ApiProperty({ description: '화면이 마지막으로 읽은 판매 정책 값', type: MatchingPolicyDto, required: false })
  @IsOptional()
  @ValidateNested()
  @Type(() => MatchingPolicyDto)
  policy?: MatchingPolicyDto;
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
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => HeldStockLinkDto)
  links?: HeldStockLinkDto[];

  @ApiProperty({ description: '바꿀 판매 정책 값', type: MatchingPolicyDto, required: false })
  @IsOptional()
  @ValidateNested()
  @Type(() => MatchingPolicyDto)
  policy?: MatchingPolicyDto;

  @ApiProperty({
    description: '바꾸는 값마다 화면이 마지막으로 읽은 값. 지금 값과 다르면 409',
    type: HeldStockExpectedDto,
  })
  @IsObject()
  @ValidateNested()
  @Type(() => HeldStockExpectedDto)
  expected: HeldStockExpectedDto;
}
