import { CustomError } from '@/lib/api/customError';
import type { CreateSalesOrderDto } from '@/lib/types/dto/orders';
import { saveOrders, type SaveResult, type SaveTarget } from './save-orders';

const payload = (channelOrderId: string): CreateSalesOrderDto => ({
  channelOrderId,
  salesChannel: '3pl',
  shippingAddress: {
    recipientName: '받는 분',
    phone: '010-0000-0000',
    postalCode: '00000',
    roadAddress: '예시 주소',
    detailAddress: '없음',
  },
  lines: [],
});
const target = (key: string, retry = false): SaveTarget => ({
  key,
  payload: payload(key),
  retry,
});
const error = (statusCode: number) =>
  new CustomError({ message: '오류', statusCode });

async function run(
  targets: SaveTarget[],
  create: jest.Mock,
  over: {
    findExisting?: jest.Mock;
    isActive?: () => boolean;
  } = {}
) {
  const results = new Map<string, SaveResult>();

  await saveOrders(targets, {
    create,
    findExisting: over.findExisting ?? jest.fn(),
    onResult: (key, result) => results.set(key, result),
    isActive: over.isActive ?? (() => true),
  });

  return results;
}

describe('주문 차례로 저장', () => {
  it('앞 주문이 끝난 뒤 다음 주문을 보내고 실패해도 이어 간다', async () => {
    let open = 0;
    const create = jest.fn(async ({ channelOrderId }: CreateSalesOrderDto) => {
      open += 1;
      expect(open).toBe(1);
      await Promise.resolve();
      open -= 1;

      if (channelOrderId === 'b') {
        throw error(400);
      }
    });
    const results = await run([target('a'), target('b'), target('c')], create);

    expect([...results.values()].map((r) => r.status)).toEqual([
      'saved',
      'failed',
      'saved',
    ]);
  });

  it('409 는 이미 있는 주문으로 건너뛰고 응답 없음은 보낸 내용을 남긴다', async () => {
    const create = jest
      .fn()
      .mockRejectedValueOnce(error(409))
      .mockRejectedValueOnce(error(500));
    const findExisting = jest.fn();
    const results = await run([target('a'), target('b')], create, {
      findExisting,
    });

    expect(results.get('a')?.status).toBe('duplicate');
    expect(results.get('b')).toMatchObject({
      status: 'unknown',
      payload: payload('b'),
    });
    expect(findExisting).not.toHaveBeenCalled();
  });

  it('다시 보낸 주문이 409 면 우리가 저장한 것인지 확인한다', async () => {
    const create = jest.fn().mockRejectedValue(error(409));
    const findExisting = jest
      .fn()
      .mockResolvedValueOnce('so')
      .mockResolvedValueOnce(null)
      .mockRejectedValueOnce(error(500));
    const results = await run(
      [target('a', true), target('b', true), target('c', true)],
      create,
      { findExisting }
    );

    expect([...results.values()].map((r) => r.status)).toEqual([
      'saved',
      'duplicate',
      'unknown',
    ]);
  });

  it('화면을 떠나면 남은 주문을 보내지 않는다', async () => {
    const create = jest.fn().mockResolvedValue(undefined);
    let active = true;
    create.mockImplementation(async () => {
      active = false;
    });

    await run([target('a'), target('b')], create, { isActive: () => active });

    expect(create).toHaveBeenCalledTimes(1);
  });

  it('409 에 실린 먼저 넣은 주문을 결과에 남긴다', async () => {
    const conflict = {
      orderNo: 'a',
      vendorName: '판매처',
      round: 2,
      createdByName: '김담당',
      createdAt: '2026-12-02T01:10:00.000Z',
    };
    const create = jest.fn().mockRejectedValue(
      new CustomError({
        message: '이미 있습니다',
        statusCode: 409,
        response: { details: { manualOrderConflict: conflict } },
      })
    );
    const results = await run([target('a')], create);

    expect(results.get('a')).toMatchObject({ status: 'duplicate', conflict });
  });
});
