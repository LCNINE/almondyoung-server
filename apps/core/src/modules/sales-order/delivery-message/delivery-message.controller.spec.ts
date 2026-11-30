import { ForbiddenException } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { createCheckpointsForTesting, PermissionCheckpoints } from '@app/authorization';
import { DeliveryMessageController } from './delivery-message.controller';
import { DeliveryMessageService } from './delivery-message.service';
import { ListDeliveryMessagesQueryDto } from './dto/list-delivery-messages.dto';

describe('DeliveryMessageController 수령자 검색', () => {
  const service = { list: jest.fn() };
  const checkpoints = createCheckpointsForTesting({
    pii: ['customer.pii.read'],
    recipient: ['fulfillment.recipient.read'],
    plain: [],
  });
  let controller: DeliveryMessageController;

  const queryOf = (over: Partial<ListDeliveryMessagesQueryDto>) =>
    Object.assign(new ListDeliveryMessagesQueryDto(), { from: '2026-11-24', to: '2026-11-30' }, over);

  beforeEach(async () => {
    service.list.mockReset();

    const module = await Test.createTestingModule({
      controllers: [DeliveryMessageController],
      providers: [
        { provide: DeliveryMessageService, useValue: service },
        { provide: PermissionCheckpoints, useValue: checkpoints },
      ],
    }).compile();

    controller = module.get(DeliveryMessageController);
  });

  it('받는 분 원문을 보는 사람은 이름으로 찾는다', () => {
    const query = queryOf({ keywordType: 'recipient', keyword: '홍' });
    void controller.list(query, { roles: ['recipient'] });

    expect(service.list).toHaveBeenCalledWith(query, true);
  });

  it.each(['plain', 'pii'])('볼 수 없는 사람(%s)의 이름 검색은 거절한다', (role) => {
    expect(() => controller.list(queryOf({ keywordType: 'recipient', keyword: '홍' }), { roles: [role] })).toThrow(
      ForbiddenException,
    );
    expect(service.list).not.toHaveBeenCalled();
  });

  it.each(['plain', 'pii'])('볼 수 없는 사람(%s)의 통합검색은 이름을 빼고 찾는다', (role) => {
    const query = queryOf({ keywordType: 'all', keyword: '홍' });
    void controller.list(query, { roles: [role] });

    expect(service.list).toHaveBeenCalledWith(query, false);
  });

  it('검색어가 없으면 수령자를 골라도 막지 않는다', () => {
    void controller.list(queryOf({ keywordType: 'recipient', keyword: ' ' }), undefined);

    expect(service.list).toHaveBeenCalled();
  });
});
