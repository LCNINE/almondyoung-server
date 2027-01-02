import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { Allow, IsIn, IsObject, IsOptional, IsString, IsUUID, Matches, MaxLength, MinLength } from 'class-validator';
import type { LedgerZoom } from '../domain/ledger-sql';
import { NoPhoneShape } from './phone-shape';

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

const trim = ({ value }: { value: unknown }): unknown => (typeof value === 'string' ? value.trim() : value);

/** AI 가 쓴 답 하나. 명세(spec)나 못 담는 이유(cannot) 중 하나만 온다 — 둘 다 없으면 «읽지 못함» 으로 적힌다. */
export class LedgerRecordBodyDto {
  @ApiProperty({ description: '사용자가 글로 물은 질문(앞뒤 공백은 지운다). 전화번호 모양이 있으면 400', minLength: 1, maxLength: 500 })
  @Transform(trim)
  @IsString()
  @MinLength(1)
  @MaxLength(500)
  @NoPhoneShape()
  question!: string;

  @ApiPropertyOptional({ description: `모델이 낸 명세. ${SPEC_DOC}`, type: 'object', additionalProperties: true })
  @IsOptional()
  @IsObject()
  spec?: Record<string, unknown>;

  @ApiPropertyOptional({ description: '모델이 장부로 담을 수 없다고 한 이유. spec 과 함께 오면 400', minLength: 1, maxLength: 400 })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(400)
  cannot?: string;

  @ApiPropertyOptional({ description: '답한 모델 id', maxLength: 64 })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  model?: string;

  @ApiPropertyOptional({ description: '다시 묻기면 앞 시도의 기록 id', format: 'uuid' })
  @IsOptional()
  @IsUUID()
  retryOf?: string;
}
