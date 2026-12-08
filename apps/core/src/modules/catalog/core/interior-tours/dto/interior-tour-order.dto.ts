import { ApiProperty } from '@nestjs/swagger';
import { IsArray, IsUUID } from 'class-validator';

export class ReorderInteriorToursDto {
  @ApiProperty({ description: '화면에 보이는 순서대로 나열한 전체 매장 ID', type: [String] })
  @IsArray()
  @IsUUID('all', { each: true })
  ids: string[];
}
