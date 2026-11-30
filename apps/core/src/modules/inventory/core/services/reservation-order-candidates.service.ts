import { Injectable } from '@nestjs/common';
import { ReservationOrderCandidatesQueryDto } from '../dto/reservation/order-candidates-query.dto';
import { ReservationOrderCandidatesResponseDto } from '../dto/reservation/order-candidates-response.dto';
import { ReservationOrderCandidatesReader } from '../readers/reservation-order-candidates.reader';

@Injectable()
export class ReservationOrderCandidatesService {
  constructor(private readonly reader: ReservationOrderCandidatesReader) {}

  async list(query: ReservationOrderCandidatesQueryDto): Promise<ReservationOrderCandidatesResponseDto> {
    return this.reader.list(query);
  }
}
