import { LABEL_SKIP_REASONS } from '@packages/domain-types';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsIn,
  IsInt,
  IsOptional,
  IsUUID,
  Min,
  ValidateNested,
} from 'class-validator';
import {
  LABEL_COPIES_MESSAGE,
  LABEL_MAX_COPIES,
  LABEL_MAX_TOTAL,
  LABEL_TOTAL_MESSAGE,
  type LabelFormat,
} from './inventory-labels.batch';
import type { LabelSkipReason, SkuLabelSize } from './label-templates';

export class LocationLabelsRequestDto {
  @ApiPropertyOptional({ description: '랙 id — 그 랙의 로케이션 전부. locationIds 와 둘 중 하나만' })
  @IsOptional()
  @IsUUID()
  rackId?: string;

  @ApiPropertyOptional({ type: [String], description: '로케이션 id 목록(1~500개). rackId 와 둘 중 하나만' })
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(LABEL_MAX_TOTAL, { message: LABEL_TOTAL_MESSAGE })
  @IsUUID('all', { each: true })
  locationIds?: string[];

  @ApiPropertyOptional({
    enum: ['zpl', 'png'],
    default: 'zpl',
    description: 'zpl = 라벨 프린터로 바로 보낼 명령(앱), png = 브라우저 인쇄용 그림(웹)',
  })
  @IsOptional()
  @IsIn(['zpl', 'png'])
  format?: LabelFormat;
}

export class SkuLabelItemDto {
  @ApiProperty()
  @IsUUID()
  skuId!: string;

  // 상한은 묶음 검사(buildLabelBatch)가 판정한다 — 중첩 DTO 검증 문구는 «items.0.» 접두가 붙어 화면에 그대로 보이기 때문이다.
  @ApiProperty({ minimum: 1, maximum: LABEL_MAX_COPIES, description: '찍을 장수' })
  @IsInt({ message: LABEL_COPIES_MESSAGE })
  @Min(1, { message: LABEL_COPIES_MESSAGE })
  copies!: number;
}

export class SkuLabelsRequestDto {
  @ApiProperty({ enum: ['30x10', '50x30'] })
  @IsIn(['30x10', '50x30'])
  size!: SkuLabelSize;

  @ApiProperty({ type: [SkuLabelItemDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(LABEL_MAX_TOTAL, { message: LABEL_TOTAL_MESSAGE })
  @ValidateNested({ each: true })
  @Type(() => SkuLabelItemDto)
  items!: SkuLabelItemDto[];

  @ApiPropertyOptional({
    enum: ['zpl', 'png'],
    default: 'zpl',
    description: 'zpl = 라벨 프린터로 바로 보낼 명령(앱), png = 브라우저 인쇄용 그림(웹)',
  })
  @IsOptional()
  @IsIn(['zpl', 'png'])
  format?: LabelFormat;
}

export class LabelSkipDto {
  @ApiProperty({ description: '요청이 준 id' })
  ref!: string;

  @ApiProperty({ type: String, nullable: true, description: '로케이션 코드 또는 SKU 코드(못 찾았으면 null)' })
  code!: string | null;

  @ApiProperty({ enum: LABEL_SKIP_REASONS })
  reason!: LabelSkipReason;
}

export class LabelImageDto {
  @ApiProperty()
  widthMm!: number;

  @ApiProperty()
  heightMm!: number;

  @ApiProperty({ description: '이 그림을 찍을 장수' })
  copies!: number;

  @ApiProperty({ description: '1비트 PNG base64. 픽셀 하나가 라벨 프린터 dot 하나(12 dot/mm)' })
  png!: string;
}

export class LabelBatchDto {
  @ApiProperty({ enum: ['zpl', 'png'] })
  format!: LabelFormat;

  @ApiProperty({ description: '프린터로 보낼 ZPL. png 이거나 그릴 것이 없으면 빈 문자열' })
  data!: string;

  @ApiPropertyOptional({ type: [LabelImageDto], description: 'png 일 때만. 라벨 종류마다 그림 하나' })
  images?: LabelImageDto[];

  @ApiProperty({ description: '그린 라벨 장수(장수 포함)' })
  labels!: number;

  @ApiProperty({ type: [LabelSkipDto] })
  skipped!: LabelSkipDto[];
}
