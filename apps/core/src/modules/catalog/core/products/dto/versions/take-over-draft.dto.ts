import { ApiProperty } from '@nestjs/swagger';
import { IsUUID, ValidateIf } from 'class-validator';

export class TakeOverDraftDto {
  @ApiProperty({
    format: 'uuid',
    nullable: true,
    description: '화면에서 본 작성자. 그사이 작성자가 바뀌었으면 409. 작성자가 없던 드래프트는 null.',
  })
  @ValidateIf((dto: TakeOverDraftDto) => dto.expectedOwnerId !== null)
  @IsUUID()
  expectedOwnerId: string | null;
}
