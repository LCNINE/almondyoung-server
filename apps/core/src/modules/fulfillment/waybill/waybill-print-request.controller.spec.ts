import { REQUIRED_PERMISSIONS_KEY } from '@app/authorization';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { FinishPrintRequestDto, LatestPrintRequestsQueryDto } from './dto/waybill-print-request.dto';
import { WaybillPrintRequestController } from './waybill-print-request.controller';

const ID = '7d4d2f5e-6f0f-4c39-9d8c-0a1b2c3d4e5f';

describe('WaybillPrintRequestController', () => {
  it.each([
    ['request', ['cs.inquiry.write']],
    ['cancel', ['cs.inquiry.write']],
    ['open', ['fulfillment.shipment.read']],
    ['latest', ['fulfillment.shipment.read', 'cs.inquiry.write']],
    ['start', ['fulfillment.warehouse.operate']],
    ['finish', ['fulfillment.warehouse.operate']],
  ])('%s 는 %s 중 하나를 요구한다', (method, permissions) => {
    expect(
      Reflect.getMetadata(REQUIRED_PERMISSIONS_KEY, Reflect.get(WaybillPrintRequestController.prototype, method)),
    ).toEqual(permissions);
  });

  it('행위자를 모르면 서비스를 부르지 않는다', () => {
    const service = { request: jest.fn() };
    const controller = new WaybillPrintRequestController(service as never);
    expect(() => controller.request(ID, { requestKey: ID }, {})).toThrow('Authenticated actor');
    expect(service.request).not.toHaveBeenCalled();
  });

  it('상자 id 를 쉼표로 받는다', () => {
    const query = plainToInstance(LatestPrintRequestsQueryDto, { shipmentIds: `${ID},${ID}` });
    expect(validateSync(query)).toEqual([]);
    expect(query.shipmentIds).toEqual([ID, ID]);
    expect(validateSync(plainToInstance(LatestPrintRequestsQueryDto, { shipmentIds: '' }))).toHaveLength(1);
    expect(validateSync(plainToInstance(LatestPrintRequestsQueryDto, { shipmentIds: 'x' }))).toHaveLength(1);
  });

  it('창고는 canceled 로 닫을 수 없다', () => {
    expect(validateSync(plainToInstance(FinishPrintRequestDto, { attempts: 1, outcome: 'canceled' }))).toHaveLength(1);
    expect(validateSync(plainToInstance(FinishPrintRequestDto, { attempts: 1, outcome: 'printed' }))).toEqual([]);
  });
});
