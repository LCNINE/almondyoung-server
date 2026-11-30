import { ForbiddenException } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { createCheckpointsForTesting, PermissionCheckpoints, REQUIRED_PERMISSIONS_KEY } from '@app/authorization';
import { DeliveryMessageController } from './delivery-message.controller';
import { DeliveryMessageService } from './delivery-message.service';
import { ListDeliveryMessagesQueryDto } from './dto/list-delivery-messages.dto';

describe('DeliveryMessageController 수령자 검색', () => {
  const service = { list: jest.fn(), listPhrases: jest.fn(), createPhrase: jest.fn(), removePhrase: jest.fn() };
  const checkpoints = createCheckpointsForTesting({
    pii: ['customer.pii.read'],
    recipient: ['fulfillment.recipient.read'],
    plain: [],
  });
  let controller: DeliveryMessageController;

  const queryOf = (over: Partial<ListDeliveryMessagesQueryDto>) =>
    Object.assign(new ListDeliveryMessagesQueryDto(), { from: '2026-11-24', to: '2026-11-30' }, over);

  beforeEach(async () => {
    jest.resetAllMocks();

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

  it('만든 사람의 id 를 넘기고 없으면 비운다', () => {
    void controller.createPhrase({ phrase: '문자' }, { userId: 'user-1', roles: ['recipient'] });
    void controller.createPhrase({ phrase: '문자' }, { roles: ['recipient'] });

    expect(service.createPhrase.mock.calls).toEqual([
      ['문자', 'user-1'],
      ['문자', null],
    ]);
  });

  it.each(['plain', 'pii'])('원문을 볼 수 없는 사람(%s)은 문구를 바꾸지 못한다', (role) => {
    expect(() => controller.createPhrase({ phrase: '문자' }, { roles: [role] })).toThrow(ForbiddenException);
    expect(() => controller.removePhrase('id', { roles: [role] })).toThrow(ForbiddenException);
    expect(service.createPhrase).not.toHaveBeenCalled();
    expect(service.removePhrase).not.toHaveBeenCalled();
  });

  it.each([
    ['listPhrases', 'order.order.read'],
    ['createPhrase', 'order.delivery_message_phrase.write'],
    ['removePhrase', 'order.delivery_message_phrase.write'],
  ] as const)('%s 는 %s 권한을 본다', (method, permission) => {
    expect(Reflect.getMetadata(REQUIRED_PERMISSIONS_KEY, DeliveryMessageController.prototype[method])).toEqual([
      permission,
    ]);
  });
});
