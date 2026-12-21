import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsOptional, IsString, IsUUID, MaxLength, MinLength } from 'class-validator';
import { NoPhoneShape } from './phone-shape';

const trim = ({ value }: { value: unknown }): unknown => (typeof value === 'string' ? value.trim() : value);

/** 고객 장부 질문 하나. 한도는 analytics 의 질문 기록(LedgerRecordBodyDto)과 같다 — 다르면 기록에서 400 이 난다. */
export class LedgerAskDto {
  @ApiProperty({ description: '직원이 글로 물은 질문(앞뒤 공백은 지운다). 전화번호 모양이 있으면 400', minLength: 1, maxLength: 500 })
  @Transform(trim)
  @IsString()
  @MinLength(1)
  @MaxLength(500)
  @NoPhoneShape()
  question!: string;

  @ApiPropertyOptional({ description: '다시 묻기면 앞 시도(틀린 시도)의 기록 id', format: 'uuid' })
  @IsOptional()
  @IsUUID()
  retryOf?: string;
}
