import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsIn,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  ValidateNested,
} from 'class-validator';
import { ALMOND_TEMPLATE_STATUSES, type AlmondTemplateStatus } from '../constants/almond-template.constants';

export class AlmondTemplatePrintCheckDto {
  @ApiProperty({ description: '주문을 막는 문제(빈 문구·작은 글자·안전선 밖 등)', type: [String] })
  @IsArray()
  @ArrayMaxSize(200)
  @IsString({ each: true })
  @MaxLength(500, { each: true })
  issues: string[];

  @ApiProperty({ description: '경고(낮은 해상도·재단 여유를 덮지 않은 가장자리 등)', type: [String] })
  @IsArray()
  @ArrayMaxSize(200)
  @IsString({ each: true })
  @MaxLength(500, { each: true })
  warnings: string[];
}

export class UpsertAlmondTemplateDto {
  @ApiPropertyOptional({ description: '갱신할 시안 id. 없으면 새로 만든다', format: 'uuid' })
  @IsOptional()
  @IsUUID()
  id?: string;

  @ApiProperty({
    description: '편집기가 내려받는 시안 JSON (version 1). 같은 상품·크기에서 title 은 유일하다',
    type: 'object',
    additionalProperties: true,
  })
  @IsObject()
  design: Record<string, unknown>;

  @ApiProperty({ description: '목록 카드에 쓰는 SVG 문자열' })
  @IsString()
  thumbnailSvg: string;

  @ApiProperty({ enum: ALMOND_TEMPLATE_STATUSES })
  @IsIn(ALMOND_TEMPLATE_STATUSES)
  status: AlmondTemplateStatus;

  @ApiPropertyOptional({
    description: '디자이너 편집기가 이 디자인으로 계산한 인쇄 전 확인. 없으면 저장된 검사 결과를 비운다',
    type: AlmondTemplatePrintCheckDto,
  })
  @IsOptional()
  @IsObject()
  @ValidateNested()
  @Type(() => AlmondTemplatePrintCheckDto)
  printCheck?: AlmondTemplatePrintCheckDto;
}

export class UpdateAlmondTemplateStatusDto {
  @ApiProperty({ enum: ALMOND_TEMPLATE_STATUSES })
  @IsIn(ALMOND_TEMPLATE_STATUSES)
  status: AlmondTemplateStatus;
}

export class AlmondTemplateSummaryResponseDto {
  @ApiProperty() id: string;
  @ApiProperty() title: string;
  @ApiProperty() productId: string;
  @ApiProperty({ example: '90x50', description: '`{widthMm}x{heightMm}`' }) size: string;
  @ApiProperty({ type: [String], example: ['#ffffff', '#00aa00'] }) colors: string[];
  @ApiProperty({ nullable: true, type: String }) industry: string | null;
  @ApiProperty({ nullable: true, type: String }) purpose: string | null;
  @ApiProperty({ nullable: true, type: String, example: 'pet', description: 'design.kind' }) kind: string | null;
  @ApiProperty({ description: '뒷면을 인쇄하는 템플릿인지' }) printsBack: boolean;
  @ApiProperty() updatedAt: string;
}

export class AlmondTemplateDetailResponseDto extends AlmondTemplateSummaryResponseDto {
  @ApiProperty({ type: 'object', additionalProperties: true }) design: Record<string, unknown>;
}

export class AdminAlmondTemplateSummaryResponseDto extends AlmondTemplateSummaryResponseDto {
  @ApiProperty({ enum: ALMOND_TEMPLATE_STATUSES }) status: AlmondTemplateStatus;
  @ApiProperty() createdBy: string;
  @ApiProperty({ nullable: true, type: String, description: '마지막으로 저장·게시 상태를 바꾼 사람' }) updatedBy:
    | string
    | null;
  @ApiProperty() createdAt: string;
}

export class AlmondTemplatePrintCheckResponseDto extends AlmondTemplatePrintCheckDto {
  @ApiProperty() checkedAt: string;
}

export class AdminAlmondTemplateDetailResponseDto extends AdminAlmondTemplateSummaryResponseDto {
  @ApiProperty({ type: 'object', additionalProperties: true }) design: Record<string, unknown>;
  @ApiProperty({
    type: AlmondTemplatePrintCheckResponseDto,
    nullable: true,
    description: '편집기로 저장한 적이 없거나 검사 없이 디자인이 바뀌었으면 null',
  })
  printCheck: AlmondTemplatePrintCheckResponseDto | null;
}

export class AlmondTemplatePreviewImageResponseDto {
  @ApiProperty({ description: 'file-service 에 올린 미리보기 JPG 의 파일 id' }) fileId: string;
}
