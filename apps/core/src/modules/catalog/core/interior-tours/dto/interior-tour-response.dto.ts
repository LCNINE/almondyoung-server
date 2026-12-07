import { ApiProperty } from '@nestjs/swagger';
import { INTERIOR_TOUR_AREA_BANDS, type InteriorTourAreaBand } from '../interior-tour.constants';

export class InteriorTourResponseDto {
  @ApiProperty() id: string;
  @ApiProperty() name: string;
  @ApiProperty() categoryId: string;
  @ApiProperty() categoryName: string;
  @ApiProperty({ type: [String] }) photoFileIds: string[];
  @ApiProperty({ nullable: true, type: String }) modelFileId: string | null;
  @ApiProperty({ nullable: true, type: String }) modelFileName: string | null;
  @ApiProperty({ nullable: true, type: Number }) modelSizeBytes: number | null;
  @ApiProperty({ nullable: true, type: String }) contactId: string | null;
  @ApiProperty({ nullable: true, type: String }) contactName: string | null;
  @ApiProperty({ nullable: true, type: String }) contactPhone: string | null;
  @ApiProperty({ nullable: true, enum: INTERIOR_TOUR_AREA_BANDS }) areaBand: InteriorTourAreaBand | null;
  @ApiProperty() isPublished: boolean;
  @ApiProperty() sortOrder: number;
  @ApiProperty() updatedAt: string;
}

export class InteriorTourCategoryResponseDto {
  @ApiProperty() id: string;
  @ApiProperty() name: string;
  @ApiProperty() sortOrder: number;
  @ApiProperty() tourCount: number;
}

export class InteriorTourContactResponseDto {
  @ApiProperty() id: string;
  @ApiProperty() name: string;
  @ApiProperty() phone: string;
  @ApiProperty({ description: '이 연락처를 쓰는 매장 수' }) tourCount: number;
}
