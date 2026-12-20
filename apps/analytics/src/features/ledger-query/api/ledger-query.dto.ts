import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Allow, IsIn, IsObject, IsOptional, IsString, Matches, MaxLength, MinLength } from 'class-validator';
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

export class LedgerSpecBodyDto {
  @ApiProperty({ description: SPEC_DOC, type: 'object', additionalProperties: true })
  @IsObject()
  spec!: Record<string, unknown>;
}

export class LedgerCellBodyDto {
  @ApiProperty({ description: '고객 키 — 격자 줄의 key 그대로' })
  @IsString()
  @MinLength(1)
  @MaxLength(255)
  key!: string;

  @ApiProperty({ description: '기간 시작일 — 격자 칸의 period 그대로', example: '2026-03-01' })
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  period!: string;

  @ApiProperty({ enum: ['y', 'q', 'm'] })
  @IsIn(['y', 'q', 'm'])
  zoom!: LedgerZoom;
}

export class LedgerRunBodyDto extends LedgerListBodyDto {
  @ApiPropertyOptional({ enum: ['y', 'q', 'm'], default: 'm', description: '격자·추이의 기간 단위: 연·분기·월' })
  @IsOptional()
  @IsIn(['y', 'q', 'm'])
  zoom?: LedgerZoom;
}
