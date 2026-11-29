import { REQUIRED_PERMISSIONS_KEY } from '@app/authorization';
import { ApplicationException } from '@app/shared';
import { ReservationReleaseController } from './reservation-release.controller';
import { StockPriorityController } from './stock-priority.controller';

describe('옛 우선할당·예약 해제 라우트', () => {
  // Reflect.getMetadata 의 target 은 Object 를 요구한다 — warehouse.controller.spec 과 같은 방식으로 핸들러를 꺼낸다
  const handlerFor = (prototype: object, name: string): object => {
    const handler: unknown = Object.getOwnPropertyDescriptor(prototype, name)?.value;
    if (typeof handler !== 'function') throw new Error(`${name} 핸들러가 없다 — 개명됐거나 삭제됐다`);
    return handler;
  };
  const priority = new StockPriorityController();
  const release = new ReservationReleaseController();
  const routes: Array<[string, () => unknown, object, string]> = [
    [
      'GET /shipments/:id/stock-priority',
      () => priority.preview(),
      handlerFor(StockPriorityController.prototype, 'preview'),
      'fulfillment.shipment.read',
    ],
    [
      'POST /shipments/:id/stock-priority',
      () => priority.prioritize(),
      handlerFor(StockPriorityController.prototype, 'prioritize'),
      'fulfillment.reservation.transfer',
    ],
    [
      'POST /shipments/:id/stock-priority/cancel',
      () => priority.cancel(),
      handlerFor(StockPriorityController.prototype, 'cancel'),
      'fulfillment.reservation.transfer',
    ],
    [
      'DELETE /inventory/reservations/:id',
      () => release.release(),
      handlerFor(ReservationReleaseController.prototype, 'release'),
      'inventory.stock.adjust',
    ],
  ];

  it.each(routes)(
    '옛 우선할당 라우트는 409 STOCK_PRIORITY_REPLACED 를 답한다 — %s',
    (_route, call, handler, permission) => {
      let thrown: unknown;
      try {
        call();
      } catch (error) {
        thrown = error;
      }
      expect(thrown).toBeInstanceOf(ApplicationException);
      const error = thrown as ApplicationException;
      expect(error.getHttpStatus()).toBe(409);
      expect(error.getErrorCode()).toBe('STOCK_PRIORITY_REPLACED');
      expect(error.message).toBe('우선할당과 예약 해제는 주문 순위로 바뀌었습니다. 화면을 새로 고쳐 주세요.');
      // 권한 선언은 라우트를 지울 때까지 그대로다
      expect(Reflect.getMetadata(REQUIRED_PERMISSIONS_KEY, handler)).toEqual([permission]);
    },
  );
});
