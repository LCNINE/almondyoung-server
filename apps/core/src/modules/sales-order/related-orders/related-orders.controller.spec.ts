import { PATH_METADATA } from '@nestjs/common/constants';
import { REQUIRED_PERMISSIONS_KEY } from '@app/authorization';
import { SalesOrdersController } from '../controllers/sales-orders.controller';

it('CS 전용 관련 주문 경로는 주문 조회 권한만 요구한다', () => {
  const method = Object.getOwnPropertyDescriptor(SalesOrdersController.prototype, 'related')?.value as object;

  expect(Reflect.getMetadata(PATH_METADATA, SalesOrdersController)).toBe('sales-orders');
  expect(Reflect.getMetadata(PATH_METADATA, method)).toBe(':id/related');
  expect(Reflect.getMetadata(REQUIRED_PERMISSIONS_KEY, method)).toEqual(['order.order.read']);
});
