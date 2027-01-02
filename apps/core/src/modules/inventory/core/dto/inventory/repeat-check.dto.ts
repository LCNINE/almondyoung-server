import { ApiProperty } from '@nestjs/swagger';
import { ArrayMaxSize, IsArray, IsUUID } from 'class-validator';

export const KNOWN_EVENT_IDS_MAX = 1000;

export class RepeatCheckDto {
  @ApiProperty({
    description: '작업자가 이미 아는 재고 이벤트 ID — 이 이벤트들은 되풀이로 보지 않는다',
    type: [String],
    maxItems: KNOWN_EVENT_IDS_MAX,
  })
  @IsArray()
  @ArrayMaxSize(KNOWN_EVENT_IDS_MAX)
  @IsUUID(undefined, { each: true })
  knownEventIds: string[];
}
