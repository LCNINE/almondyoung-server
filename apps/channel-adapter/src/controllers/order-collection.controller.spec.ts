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
  it('접수되면 결과만 돌려주고, 누른 사람을 시작한 쪽으로 넘긴다', async () => {
    const { controller, service } = makeController();
    service.start.mockResolvedValue({ result: 'accepted' });

    await expect(controller.run('naver', { userId: 'u1', name: '이담당', login_id: 'lee' })).resolves.toEqual({
      channel: 'naver',
      result: 'accepted',
    });
    expect(service.start).toHaveBeenCalledWith('naver', { kind: 'user', userId: 'u1', name: '이담당' });
  });

  it('이름이 없는 옛 토큰은 아이디·이메일을 표시 이름으로 쓰지 않는다', async () => {
    const { controller, service } = makeController();
    service.start.mockResolvedValue({ result: 'accepted' });

    await controller.run('naver', { userId: 'u1', login_id: 'lee', email: 'worker@example.invalid' });

    expect(service.start).toHaveBeenCalledWith('naver', { kind: 'user', userId: 'u1', name: null });
  });

  it('이미 돌고 있으면 시작 시각과 시작한 쪽을 싣는다', async () => {
    const { controller, service } = makeController();
    service.start.mockResolvedValue({
      result: 'already_running',
      running: { runningSince: new Date('2026-12-02T05:30:00.000Z'), startedBy: { kind: 'cron' } },
    });

    await expect(controller.run('coupang', { userId: 'u1' })).resolves.toEqual({
      channel: 'coupang',
      result: 'already_running',
      runningSince: '2026-12-02T05:30:00.000Z',
      startedBy: { kind: 'cron' },
    });
  });

  it('누가 돌리는지 모르면 결과만 싣는다', async () => {
    const { controller, service } = makeController();
    service.start.mockResolvedValue({ result: 'already_running', running: null });

    await expect(controller.run('coupang', { userId: 'u1' })).resolves.toEqual({
      channel: 'coupang',
      result: 'already_running',
    });
  });

  it('모르는 채널은 400', async () => {
    const { controller, service } = makeController();

    await expect(controller.run('gmarket', { userId: 'u1' })).rejects.toBeInstanceOf(BadRequestException);
    expect(service.start).not.toHaveBeenCalled();
  });
});
