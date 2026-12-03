import { ApiProperty } from '@nestjs/swagger';

export class OrderStepCountResponseDto {
  @ApiProperty({ description: '그 단계에서 남은 건수' })
  count!: number;
}
