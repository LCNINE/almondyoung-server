import { ApiProperty } from '@nestjs/swagger';

export class AdminPrivacyIncidentReportListItemDto {
  @ApiProperty() id!: string;
  @ApiProperty() name!: string;
  @ApiProperty() phoneNumber!: string;
  @ApiProperty() hasDamage!: boolean;
  @ApiProperty() imageCount!: number;
  @ApiProperty({ description: '같은 번호의 전체 제보 수(자기 포함)' }) samePhoneCount!: number;
  @ApiProperty() createdAt!: Date;
}

export class AdminPrivacyIncidentReportListResponseDto {
  @ApiProperty({ type: [AdminPrivacyIncidentReportListItemDto] }) data!: AdminPrivacyIncidentReportListItemDto[];
  @ApiProperty() total!: number;
  @ApiProperty() page!: number;
  @ApiProperty() limit!: number;
}

export class AdminPrivacyIncidentReportImageDto {
  @ApiProperty() fileId!: string;
  @ApiProperty() sortOrder!: number;
}

export class AdminPrivacyIncidentSamePhoneReportDto {
  @ApiProperty() id!: string;
  @ApiProperty() createdAt!: Date;
  @ApiProperty() hasDamage!: boolean;
}

export class AdminPrivacyIncidentReportDetailDto {
  @ApiProperty() id!: string;
  @ApiProperty({ nullable: true, type: String }) userId!: string | null;
  @ApiProperty() name!: string;
  @ApiProperty() phoneNumber!: string;
  @ApiProperty({ nullable: true, type: String }) damageDescription!: string | null;
  @ApiProperty() consentedAt!: Date;
  @ApiProperty() createdAt!: Date;
  @ApiProperty({ type: [AdminPrivacyIncidentReportImageDto] }) images!: AdminPrivacyIncidentReportImageDto[];
  @ApiProperty({ type: [AdminPrivacyIncidentSamePhoneReportDto], description: '같은 번호의 다른 제보(최신순)' })
  samePhoneReports!: AdminPrivacyIncidentSamePhoneReportDto[];
}

export class AdminPrivacyIncidentReportImageLinkDto {
  @ApiProperty({ description: '5분 동안 열리는 캡처 주소' }) url!: string;
  @ApiProperty() expiresAt!: string;
}

export class AdminPrivacyIncidentReportExportRowDto {
  @ApiProperty() id!: string;
  @ApiProperty() name!: string;
  @ApiProperty() phoneNumber!: string;
  @ApiProperty() createdAt!: Date;
  @ApiProperty({ nullable: true, type: String }) damageDescription!: string | null;
  @ApiProperty() imageCount!: number;
}
