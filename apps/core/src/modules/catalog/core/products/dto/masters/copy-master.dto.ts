import { ApiProperty } from '@nestjs/swagger';
import { IsOptional, IsUUID } from 'class-validator';

export class CopyMasterDto {
  @ApiProperty({
    description: '복사할 버전 ID. 없으면 active 버전, 그것도 없으면 가장 최근 버전',
    required: false,
  })
  @IsUUID()
  @IsOptional()
  versionId?: string;
}
