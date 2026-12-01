import { BadRequestException } from '@nestjs/common';
import type { OrderCollectionRunService } from '../services/order-collection/order-collection-run.service';
import { OrderCollectionController } from './order-collection.controller';

function makeController() {
  const service = { listStatus: jest.fn(), start: jest.fn() } satisfies Pick<
    jest.Mocked<OrderCollectionRunService>,
    'listStatus' | 'start'
  >;

  return { controller: new OrderCollectionController(service as unknown as OrderCollectionRunService), service };
}

describe('OrderCollectionController', () => {
  it.each(['accepted', 'already_running'] as const)('시작 결과 %s 를 그대로 돌려준다', async (result) => {
    const { controller, service } = makeController();
    service.start.mockResolvedValue(result);

    await expect(controller.run('naver')).resolves.toEqual({ channel: 'naver', result });
    expect(service.start).toHaveBeenCalledWith('naver');
  });

  it('모르는 채널은 400', async () => {
    const { controller, service } = makeController();

    await expect(controller.run('gmarket')).rejects.toBeInstanceOf(BadRequestException);
    expect(service.start).not.toHaveBeenCalled();
  });
});
