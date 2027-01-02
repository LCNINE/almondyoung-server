import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayUnique,
  Equals,
  IsArray,
  IsIn,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import {
  INTERIOR_QUOTE_BUDGETS,
  INTERIOR_QUOTE_FILE_KINDS,
  INTERIOR_QUOTE_LIKES,
  INTERIOR_QUOTE_TIMINGS,
} from '@packages/event-contracts/streams/interior.stream';
import { INTERIOR_TOUR_CONTACT_NAME_MAX, INTERIOR_TOUR_CONTACT_PHONE_PATTERN } from '../interior-tour.constants';

export const INTERIOR_QUOTE_REFERENCE_MAX = 3;
export const INTERIOR_QUOTE_FILE_MAX = 30;

// 위치·이름은 메일 제목에도 들어가므로 줄바꿈까지 한 칸으로 줄인다
const oneLine = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : value;
const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

export class InteriorQuoteFileDto {
  @ApiProperty() @IsUUID() fileId: string;

  @ApiProperty({ enum: INTERIOR_QUOTE_FILE_KINDS })
  @IsIn(INTERIOR_QUOTE_FILE_KINDS)
  kind: (typeof INTERIOR_QUOTE_FILE_KINDS)[number];
}

export class CreateInteriorQuoteDto {
  @ApiProperty({ description: '신청 화면이 한 번 만든 id. 다시 보내도 한 건이다' })
  @IsUUID()
  id: string;

  @ApiProperty({ type: [String], description: '마음에 든 매장' })
  @IsArray()
  @ArrayMaxSize(INTERIOR_QUOTE_REFERENCE_MAX)
  @ArrayUnique()
  @IsUUID(undefined, { each: true })
  tourIds: string[];

  @ApiProperty({ enum: INTERIOR_QUOTE_LIKES, isArray: true })
  @IsArray()
  @ArrayUnique()
  @IsIn(INTERIOR_QUOTE_LIKES, { each: true })
  likes: (typeof INTERIOR_QUOTE_LIKES)[number][];

  @ApiProperty({ example: '부천 중동' })
  @Transform(oneLine)
  @IsString()
  @IsNotEmpty({ message: '샵 위치를 입력하세요.' })
  @MaxLength(100)
  region: string;

  @ApiPropertyOptional({ description: '넓이(㎡). 모르면 비우고 임대차계약서를 올린다' })
  @IsOptional()
  @IsNumber()
  @Min(1)
  @Max(10000)
  areaM2?: number;

  @ApiProperty({ enum: INTERIOR_QUOTE_TIMINGS })
  @IsIn(INTERIOR_QUOTE_TIMINGS)
  timing: (typeof INTERIOR_QUOTE_TIMINGS)[number];

  @ApiProperty({ enum: INTERIOR_QUOTE_BUDGETS })
  @IsIn(INTERIOR_QUOTE_BUDGETS)
  budget: (typeof INTERIOR_QUOTE_BUDGETS)[number];

  @ApiPropertyOptional()
  @Transform(trim)
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  note?: string;

  @ApiProperty()
  @Transform(oneLine)
  @IsString()
  @IsNotEmpty({ message: '이름을 입력하세요.' })
  @MaxLength(INTERIOR_TOUR_CONTACT_NAME_MAX)
  name: string;

  @ApiProperty({ example: '010-0000-0000' })
  @Transform(trim)
  @IsString()
  @Matches(INTERIOR_TOUR_CONTACT_PHONE_PATTERN, { message: '전화번호를 확인해 주세요.' })
  phone: string;

  @ApiProperty({ type: [InteriorQuoteFileDto] })
  @IsArray()
  @ArrayMaxSize(INTERIOR_QUOTE_FILE_MAX)
  @ArrayUnique((file: InteriorQuoteFileDto) => file.fileId)
  @ValidateNested({ each: true })
  @Type(() => InteriorQuoteFileDto)
  files: InteriorQuoteFileDto[];

  @ApiProperty({ description: '시공사에 신청 내용과 연락처를 전달하는 데 동의' })
  @Equals(true, { message: '전달 동의가 필요합니다.' })
  consent: boolean;
}

export class InteriorQuoteFileLinkDto {
  @ApiProperty() url: string;
}
