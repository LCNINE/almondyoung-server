import { ApiProperty } from '@nestjs/swagger';

export class AllocationExcludedViewDto {
  @ApiProperty({
    nullable: true,
    description: '자유입력 사유는 상자 요약에서 기본 비노출(null)',
  })
  reason: string | null;
  @ApiProperty({ nullable: true }) at: string | null;
}

export class ShipHoldViewDto {
  @ApiProperty({
    nullable: true,
    description: '자유입력 사유는 상자 요약에서 기본 비노출(null)',
  })
  reason: string | null;
  @ApiProperty({ nullable: true }) at: string | null;
  @ApiProperty() until: string;
}

export class StockHoldViewDto {
  @ApiProperty({ type: AllocationExcludedViewDto, nullable: true }) excluded: AllocationExcludedViewDto | null;
  @ApiProperty({ type: ShipHoldViewDto, nullable: true }) shipHold: ShipHoldViewDto | null;
}
