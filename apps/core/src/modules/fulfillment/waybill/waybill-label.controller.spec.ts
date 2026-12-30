import { PII_RESPONSE_KEY, REQUIRED_PERMISSIONS_KEY, OPEN_WITH_RECIPIENT } from '@app/authorization';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { WaybillLabelQueryDto } from './dto/waybill.dto';
import { WaybillLabelController } from './waybill-label.controller';

describe('WaybillLabelController', () => {
  it('label 은 shipmentId 를 서비스에 그대로 넘긴다', async () => {
    const svc = {
      renderLabel: jest.fn().mockResolvedValue({ waybillId: 'w1', trackingNo: 'T', format: 'zpl', data: '^XA^XZ' }),
    };
    const controller = new WaybillLabelController(svc as never);
    await expect(controller.label('s1', {})).resolves.toMatchObject({ format: 'zpl' });
    expect(svc.renderLabel).toHaveBeenCalledWith('s1', 'zpl');
  });

  it('format=bmp 를 서비스에 넘긴다', async () => {
    const svc = { renderLabel: jest.fn().mockResolvedValue({}) };
    await new WaybillLabelController(svc as never).label('s1', { format: 'bmp' });
    expect(svc.renderLabel).toHaveBeenCalledWith('s1', 'bmp');
  });

  it.each([
    [{}, 0],
    [{ format: 'zpl' }, 0],
    [{ format: 'bmp' }, 0],
    [{ format: 'pdf' }, 1],
    [{ format: '' }, 1],
  ])('조회 조건 %j 의 검증 오류는 %i 개다', (query, errors) => {
    expect(validateSync(plainToInstance(WaybillLabelQueryDto, query))).toHaveLength(errors);
  });

  it('confirmPrint 는 지문과 행위자를 서비스에 넘긴다', async () => {
    const svc = { confirmPrint: jest.fn().mockResolvedValue({ fingerprint: 'f', revision: 1, printedAt: 't' }) };
    const controller = new WaybillLabelController(svc as never);
    await controller.confirmPrint('s1', { fingerprint: 'f' }, { userId: 'u1' });
    expect(svc.confirmPrint).toHaveBeenCalledWith('s1', 'f', { id: 'u1' });
    expect(() => controller.confirmPrint('s1', { fingerprint: 'f' }, {})).toThrow('Authenticated actor');
    expect(
      Reflect.getMetadata(REQUIRED_PERMISSIONS_KEY, Reflect.get(WaybillLabelController.prototype, 'confirmPrint')),
    ).toEqual(['fulfillment.warehouse.operate']);
  });

  it('출고 조회 권한을 요구한다', () => {
    expect(
      Reflect.getMetadata(REQUIRED_PERMISSIONS_KEY, Reflect.get(WaybillLabelController.prototype, 'label')),
    ).toEqual(['fulfillment.shipment.read']);
  });

  it('프린터 응답을 가릴 수 없는 받는 분 정보로 선언한다', () => {
    expect(Reflect.getMetadata(PII_RESPONSE_KEY, Reflect.get(WaybillLabelController.prototype, 'label'))).toMatchObject(
      {
        fields: { data: 'text' },
        subjects: [{ param: 'shipmentId', type: 'shipment' }],
        rawWith: OPEN_WITH_RECIPIENT,
        opaque: true,
      },
    );
  });
});
