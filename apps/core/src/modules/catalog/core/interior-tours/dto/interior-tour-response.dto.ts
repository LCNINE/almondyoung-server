import { ApiProperty } from '@nestjs/swagger';
import { INTERIOR_TOUR_AREA_BANDS, type InteriorTourAreaBand } from '../interior-tour.constants';

export class InteriorTourResponseDto {
  @ApiProperty() id: string;
  @ApiProperty() name: string;
  @ApiProperty() categoryId: string;
  @ApiProperty() categoryName: string;
  @ApiProperty({ type: [String] }) photoFileIds: string[];
  @ApiProperty({ nullable: true, type: String }) siteUrl: string | null;
  @ApiProperty({ nullable: true, type: String }) siteFileName: string | null;
  @ApiProperty({ nullable: true, type: Number }) siteSizeBytes: number | null;
  @ApiProperty({ nullable: true, type: String }) contactId: string | null;
  @ApiProperty({ nullable: true, type: String }) contactName: string | null;
  @ApiProperty({ nullable: true, type: String }) contactPhone: string | null;
  @ApiProperty({ description: '온라인 견적 신청을 받는 매장인지(연락처에 이메일이 있음)' }) acceptsQuotes: boolean;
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
  @ApiProperty({ nullable: true, type: String, description: '견적 신청 메일을 받을 주소' }) email: string | null;
  @ApiProperty({ description: '이 연락처를 쓰는 매장 수' }) tourCount: number;
}
