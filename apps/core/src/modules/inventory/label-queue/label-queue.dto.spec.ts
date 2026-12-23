import { ArgumentMetadata, BadRequestException } from '@nestjs/common';
import { LABEL_MAX_COPIES } from '@packages/domain-types';
import { createGlobalValidationPipe } from '../../../platform/http/validation-pipe';
import {
  LABEL_QUEUE_DELETE_MESSAGE,
  LabelQueueAddDto,
  LabelQueueConsumeDto,
  LabelQueueDeleteDto,
  LabelQueueListQueryDto,
  LabelQueueReceiveDto,
  LabelQueueSetCopiesDto,
} from './label-queue.dto';

const pipe = createGlobalValidationPipe();
const meta = (metatype: ArgumentMetadata['metatype']): ArgumentMetadata => ({ type: 'body', metatype, data: '' });
const ID = '11111111-1111-4111-8111-111111111111';

async function rejection(value: unknown, metatype: ArgumentMetadata['metatype']): Promise<string[]> {
  try {
    await pipe.transform(value, meta(metatype));
  } catch (e) {
    if (e instanceof BadRequestException) return (e.getResponse() as { message: string[] }).message;
    throw e;
  }
  throw new Error('rejected 를 기대했다');
}

describe('인쇄대기 DTO', () => {
  it.each([0, 1.5, LABEL_MAX_COPIES + 1])('매수 %p 는 매수 고치기에서 거절한다', async (copies) => {
    const messages = await rejection({ copies }, LabelQueueSetCopiesDto);
    expect(messages[0]).toContain(`라벨 장수는 1~${LABEL_MAX_COPIES} 사이여야 합니다.`);
  });

  it.each([0, 1.5, LABEL_MAX_COPIES + 1])('매수 %p 는 쌓기에서 거절한다', async (copies) => {
    await rejection({ items: [{ skuId: ID, copies, received: true }] }, LabelQueueAddDto);
  });

  it.each([0, 1.5, LABEL_MAX_COPIES + 1])('매수 %p 는 consume 에서 거절한다', async (copies) => {
    await rejection({ items: [{ id: ID, copies }] }, LabelQueueConsumeDto);
  });

  it('consume 은 같은 줄을 상한 이하로 나눠 여러 번 받는다', async () => {
    const items = [
      { id: ID, copies: LABEL_MAX_COPIES },
      { id: ID, copies: 20 },
    ];

    await expect(pipe.transform({ items }, meta(LabelQueueConsumeDto))).resolves.toMatchObject({ items });
  });

  it('매수 상한은 받는다', async () => {
    const dto = (await pipe.transform(
      { copies: LABEL_MAX_COPIES },
      meta(LabelQueueSetCopiesDto),
    )) as LabelQueueSetCopiesDto;
    expect(dto.copies).toBe(LABEL_MAX_COPIES);
  });

  it('쌓기 항목이 없거나 500개를 넘으면 거절한다', async () => {
    await rejection({ items: [] }, LabelQueueAddDto);
    const items = Array.from({ length: 501 }, () => ({ skuId: ID, copies: 1, received: true }));
    await rejection({ items }, LabelQueueAddDto);
  });

  it('received 가 없으면 거절한다', async () => {
    await rejection({ items: [{ skuId: ID, copies: 1 }] }, LabelQueueAddDto);
  });

  it('delete 에 ids 와 all 을 둘 다 보내면 거절한다', async () => {
    expect(await rejection({ ids: [ID], all: true }, LabelQueueDeleteDto)).toContain(LABEL_QUEUE_DELETE_MESSAGE);
  });

  it('delete 에 둘 다 없으면 거절한다', async () => {
    expect(await rejection({}, LabelQueueDeleteDto)).toContain(LABEL_QUEUE_DELETE_MESSAGE);
  });

  it('delete 에 all false 는 거절한다', async () => {
    await rejection({ all: false }, LabelQueueDeleteDto);
  });

  it('delete 는 ids 만 또는 all 만 받는다', async () => {
    const byIds = (await pipe.transform({ ids: [ID] }, meta(LabelQueueDeleteDto))) as LabelQueueDeleteDto;
    expect(byIds.ids).toEqual([ID]);
    const byAll = (await pipe.transform({ all: true }, meta(LabelQueueDeleteDto))) as LabelQueueDeleteDto;
    expect(byAll.all).toBe(true);
  });

  it('목록 정렬은 created·name·supplier 만 받는다', async () => {
    await rejection({ sort: 'price' }, LabelQueueListQueryDto);
    const dto = (await pipe.transform({ sort: 'supplier' }, meta(LabelQueueListQueryDto))) as LabelQueueListQueryDto;
    expect(dto.sort).toBe('supplier');
  });

  it.each([[[]], [[{ skuId: ID, copies: 1, received: true }]], ['x'], [null]])(
    '쌓기 항목이 객체가 아니면(%j) 거절한다',
    async (item) => {
      await rejection({ items: [item] }, LabelQueueAddDto);
    },
  );

  it.each([[[]], [[{ id: ID, copies: 1 }]], ['x'], [null]])(
    'consume 항목이 객체가 아니면(%j) 거절한다',
    async (item) => {
      await rejection({ items: [item] }, LabelQueueConsumeDto);
    },
  );

  it('목록의 창고는 uuid 만 받고, 안 보내도 된다', async () => {
    await rejection({ warehouseId: '부천' }, LabelQueueListQueryDto);

    // 두 번째는 version·variant 자리가 없는 옛 창고 id 다.
    for (const warehouseId of [ID, '00000000-0000-0000-0000-000000000001']) {
      await expect(pipe.transform({ warehouseId }, meta(LabelQueueListQueryDto))).resolves.toMatchObject({
        warehouseId,
      });
    }
  });

  it('입고는 줄마다 고른 선반을 받고, 안 보내면 칸을 만들지 않는다', async () => {
    const body = { ids: [ID], warehouseId: ID, idempotencyKey: 'k' };
    const shelves = [{ id: ID, locationId: ID, rememberAsUsual: true }];

    await expect(pipe.transform({ ...body, shelves }, meta(LabelQueueReceiveDto))).resolves.toMatchObject({ shelves });
    expect(JSON.stringify(await pipe.transform(body, meta(LabelQueueReceiveDto)))).not.toContain('shelves');
  });

  it.each([
    [{ id: 'line', locationId: ID }],
    [{ id: ID, locationId: 'Z-02-09' }],
    [{ id: ID }],
    [{ id: ID, locationId: ID, rememberAsUsual: 'yes' }],
    [[]],
    [null],
  ])('입고 선반 %j 는 거절한다', async (shelf) => {
    await rejection({ ids: [ID], warehouseId: ID, idempotencyKey: 'k', shelves: [shelf] }, LabelQueueReceiveDto);
  });
});
