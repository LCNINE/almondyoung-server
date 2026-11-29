import { REQUIRED_PERMISSIONS_KEY } from '@app/authorization';
import { ApplicationException } from '@app/shared';
import { ReservationReleaseController } from './reservation-release.controller';
import { StockPriorityController } from './stock-priority.controller';

describe('옛 우선할당·예약 해제 라우트', () => {
  const routes: Array<[string, () => unknown, Function, string]> = [
    [
      'GET /shipments/:id/stock-priority',
      () => new StockPriorityController().preview(),
      StockPriorityController.prototype.preview,
      'fulfillment.shipment.read',
    ],
    [
      'POST /shipments/:id/stock-priority',
      () => new StockPriorityController().prioritize(),
      StockPriorityController.prototype.prioritize,
      'fulfillment.reservation.transfer',
    ],
    [
      'POST /shipments/:id/stock-priority/cancel',
      () => new StockPriorityController().cancel(),
      StockPriorityController.prototype.cancel,
      'fulfillment.reservation.transfer',
    ],
    [
      'DELETE /inventory/reservations/:id',
      () => new ReservationReleaseController().release(),
      ReservationReleaseController.prototype.release,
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
