import { ApiProperty } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsIn, IsInt, IsUUID, Min } from 'class-validator';

export const PRINT_REQUEST_OUTCOMES = ['printed', 'not_printed', 'canceled'] as const;
export type PrintRequestOutcome = (typeof PRINT_REQUEST_OUTCOMES)[number];

export class WaybillPrintRequestDto {
  @ApiProperty()
  id: string;

  @ApiProperty()
  shipmentId: string;

  @ApiProperty({ nullable: true, type: String, description: '상자의 지금 송장번호' })
  trackingNo: string | null;

  @ApiProperty()
  requestedAt: string;

  @ApiProperty({ description: '창고에서 출력을 누른 횟수. 0 이면 아직 아무도 누르지 않았다' })
  attempts: number;

  @ApiProperty({ nullable: true, type: String })
  lastAttemptAt: string | null;

  @ApiProperty({ nullable: true, enum: PRINT_REQUEST_OUTCOMES, description: 'null 이면 아직 열린 요청' })
  outcome: PrintRequestOutcome | null;

  @ApiProperty({ nullable: true, type: String })
  closedAt: string | null;
}

export class OpenPrintRequestsQueryDto {
  @ApiProperty()
  @IsUUID()
  warehouseId: string;
}

export class LatestPrintRequestsQueryDto {
  @ApiProperty({ type: [String], description: '쉼표로 이은 상자 id' })
  @Transform(({ value }: { value: unknown }) => (typeof value === 'string' ? value.split(',').filter(Boolean) : value))
  @ArrayMinSize(1)
  @ArrayMaxSize(50)
  @IsUUID(undefined, { each: true })
  shipmentIds: string[];
}

export class CreatePrintRequestDto {
  @ApiProperty({ description: '누를 때마다 새로 만드는 키. 응답을 못 받았으면 같은 키로 다시 보낸다' })
  @IsUUID()
  requestKey: string;
}

export class StartPrintRequestDto {
  @ApiProperty({ description: '화면이 본 출력 횟수. 지금 값과 다르면 409' })
  @IsInt()
  @Min(0)
  attempts: number;
}

export class FinishPrintRequestDto {
  @ApiProperty({ description: '화면이 본 출력 횟수. 지금 값과 다르면 409' })
  @IsInt()
  @Min(0)
  attempts: number;

  @ApiProperty({ enum: ['printed', 'not_printed'], description: 'printed 는 종이를 눈으로 본 뒤에만 보낸다' })
  @IsIn(['printed', 'not_printed'])
  outcome: 'printed' | 'not_printed';
}
