import { ApiProperty } from '@nestjs/swagger';

export class AnswerRevisionResponseDto {
  @ApiProperty({ description: '이력 ID' })
  id: string;

  @ApiProperty({ description: '그 버전을 쓴 관리자 사용자 ID' })
  adminUserId: string;

  @ApiProperty({ description: '그 버전의 답변 내용' })
  content: string;

  @ApiProperty({ description: '그 버전을 쓴 시각 (ISO 8601)', example: '2025-12-05T10:30:00.000Z' })
  writtenAt: string;
}
