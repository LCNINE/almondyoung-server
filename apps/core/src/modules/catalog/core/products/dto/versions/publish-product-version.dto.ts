import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsOptional, IsUUID } from 'class-validator';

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
}
