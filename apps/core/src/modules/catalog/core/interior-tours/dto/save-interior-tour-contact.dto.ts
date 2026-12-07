import { ApiProperty } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsNotEmpty, IsString, Matches, MaxLength } from 'class-validator';
import { INTERIOR_TOUR_CONTACT_NAME_MAX, INTERIOR_TOUR_CONTACT_PHONE_PATTERN } from '../interior-tour.constants';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

export class SaveInteriorTourContactDto {
  @ApiProperty({ description: '상담 연락처 이름', maxLength: INTERIOR_TOUR_CONTACT_NAME_MAX, example: '홈랩스 대표' })
  @Transform(trim)
  @IsString()
  @IsNotEmpty({ message: '연락처 이름을 입력하세요.' })
  @MaxLength(INTERIOR_TOUR_CONTACT_NAME_MAX)
  name: string;

  @ApiProperty({ description: '상담 전화번호', example: '010-0000-0000' })
  @Transform(trim)
  @IsString()
  @Matches(INTERIOR_TOUR_CONTACT_PHONE_PATTERN, { message: '상담 전화번호 형식이 올바르지 않습니다.' })
  phone: string;
}
