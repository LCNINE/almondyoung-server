import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayUnique, IsArray, IsIn, IsOptional, IsUUID, ValidateNested } from 'class-validator';
import { HeldStockChangeDto } from '../../../../../product-matching/dto/held-stock-change.dto';

export class PublishProductVersionDto {
  @ApiPropertyOptional({ enum: ['bulk_import'], description: '대량 작업의 동기화를 후순위로 처리한다.' })
  @IsOptional()
  @IsIn(['bulk_import'])
  origin?: 'bulk_import';

  @ApiPropertyOptional({
    format: 'uuid',
    nullable: true,
    description: '조회한 활성 버전과 다르면 발행하지 않는다. null 은 판매 중인 버전이 없어야 한다는 뜻이다.',
  })
  @IsOptional()
  @IsUUID()
  expectedActiveVersionId?: string | null;

  @ApiPropertyOptional({
    format: 'uuid',
    nullable: true,
    description: '화면에서 본 드래프트 작성자. 그사이 바뀌었으면 409. null 은 작성자가 없어야 한다는 뜻이다.',
  })
  @IsOptional()
  @IsUUID()
  expectedOwnerId?: string | null;

  @ApiPropertyOptional({
    type: [HeldStockChangeDto],
    maxItems: 500,
    description:
      '발행과 한 트랜잭션으로 적용할 재고 연결과 판매 방식. 하나라도 그사이 바뀌었으면 발행하지 않는다. order.matching.write 권한이 필요하다.',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(500)
  @ArrayUnique((item: HeldStockChangeDto | null) => String(item?.variantId).toLowerCase())
  @ValidateNested({ each: true })
  @Type(() => HeldStockChangeDto)
  heldStock?: HeldStockChangeDto[];
}
