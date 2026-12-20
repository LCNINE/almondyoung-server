import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Allow, IsIn, IsObject, IsOptional } from 'class-validator';
import type { LedgerZoom } from '../domain/ledger-sql';

const SPEC_DOC = '질의 명세. 모양과 식 검사는 domain/ledger-spec.ts 가 한다(틀리면 400 과 이유).';

export class LedgerListBodyDto {
  // 명세는 칸마다 모양이 다른 JSON 이라 DTO 클래스로 풀지 않고 zod 로 검증한다.
  @ApiProperty({ description: SPEC_DOC, type: 'object', additionalProperties: true })
  @IsObject()
  spec!: Record<string, unknown>;

  @ApiPropertyOptional({ description: '고른 묶음 — 구간이면 번호(정수), 식으로 묶었으면 그 값(글자)' })
  @Allow()
  bin?: number | string;
}

export class LedgerRunBodyDto extends LedgerListBodyDto {
  @ApiPropertyOptional({ enum: ['y', 'q', 'm'], default: 'm', description: '격자·추이의 기간 단위: 연·분기·월' })
  @IsOptional()
  @IsIn(['y', 'q', 'm'])
  zoom?: LedgerZoom;
}
