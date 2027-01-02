import { ApiProperty } from '@nestjs/swagger';

export class SubmitPrivacyIncidentReportResponseDto {
  @ApiProperty({ example: true })
  received!: true;
}
