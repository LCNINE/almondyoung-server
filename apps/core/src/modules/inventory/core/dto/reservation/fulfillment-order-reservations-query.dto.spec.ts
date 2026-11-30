import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { FulfillmentOrderReservationsQueryDto } from './fulfillment-order-reservations-query.dto';

describe('FO reservations pagination', () => {
  async function errors(input: Record<string, unknown>) {
    return validate(plainToInstance(FulfillmentOrderReservationsQueryDto, input));
  }

  it('기본 페이지와 제한 내 정수를 받는다', async () => {
    const defaults = plainToInstance(FulfillmentOrderReservationsQueryDto, {});
    expect(defaults).toMatchObject({ limit: 20, offset: 0 });
    expect(await errors({ limit: '100', offset: '10000' })).toEqual([]);
  });

  it.each([
    { limit: '0' },
    { limit: '101' },
    { limit: '1.5' },
    { limit: '-1' },
    { offset: '-1' },
    { offset: '10001' },
    { offset: '1.5' },
    { limit: '1e2' },
    { offset: '01' },
  ])('잘못된 페이지 %p를 거절한다', async (input) => {
    expect(await errors(input)).not.toEqual([]);
  });
});
