import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { ArrayMaxSize, ArrayNotEmpty, IsArray, IsInt, IsOptional, IsString, MaxLength, Min } from 'class-validator';
import { IMAGES_PER_CHUNK } from '@packages/product-description';

export class ExtractFactsDto {
  @ApiProperty({
    description: `분석할 이미지의 fileId. 한 번에 ${IMAGES_PER_CHUNK}장까지 — 그 이상은 클라이언트가 청크로 나눠 보낸다.`,
    type: [String],
    maxItems: IMAGES_PER_CHUNK,
  })
  @IsArray()
  @ArrayNotEmpty({ message: '이미지를 1장 이상 첨부해주세요.' })
  @ArrayMaxSize(IMAGES_PER_CHUNK, {
    message: `한 번에 분석할 수 있는 이미지는 ${IMAGES_PER_CHUNK}장까지입니다.`,
  })
  @IsString({ each: true })
  fileIds: string[];

  @ApiPropertyOptional({ description: '상품명. 있으면 이 상품의 사진인지도 함께 본다.' })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  productName?: string;

  @ApiPropertyOptional({
    description: '첫 사진의 순서(0부터). 있으면 문장마다 출처 사진을 함께 돌려준다. 없으면 문장을 글자로만 돌려준다.',
  })
  @IsOptional()
  @IsInt()
  @Min(0)
  startOrder?: number;
}
