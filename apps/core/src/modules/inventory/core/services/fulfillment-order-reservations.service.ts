import { Injectable } from '@nestjs/common';
import { FulfillmentOrderReservationsQueryDto } from '../dto/reservation/fulfillment-order-reservations-query.dto';
import { FulfillmentOrderReservationsResponseDto } from '../dto/reservation/fulfillment-order-reservations-response.dto';
import { FulfillmentOrderReservationsReader } from '../readers/fulfillment-order-reservations.reader';

@Injectable()
export class FulfillmentOrderReservationsService {
  constructor(private readonly reader: FulfillmentOrderReservationsReader) {}

  async list(
    foId: string,
    query: FulfillmentOrderReservationsQueryDto,
  ): Promise<FulfillmentOrderReservationsResponseDto> {
    return this.reader.list(foId, query);
  }
}
