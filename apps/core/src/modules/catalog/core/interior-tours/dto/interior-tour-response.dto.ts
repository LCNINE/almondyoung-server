import { ApiProperty } from '@nestjs/swagger';

export class InteriorTourResponseDto {
  @ApiProperty() id: string;
  @ApiProperty() name: string;
  @ApiProperty() categoryId: string;
  @ApiProperty() categoryName: string;
  @ApiProperty({ type: [String] }) photoFileIds: string[];
  @ApiProperty({ nullable: true, type: String }) modelFileId: string | null;
  @ApiProperty({ nullable: true, type: String }) modelFileName: string | null;
  @ApiProperty({ nullable: true, type: Number }) modelSizeBytes: number | null;
  @ApiProperty({ nullable: true, type: String }) contactName: string | null;
  @ApiProperty({ nullable: true, type: String }) contactPhone: string | null;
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
