import { randomUUID } from 'crypto';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { UsersBatchQueryDto } from './users-batch-query.dto';

// main.ts 전역 파이프와 같은 변환 옵션
const opts = { enableImplicitConversion: true };
const errorsOf = async (ids: unknown) => validate(plainToInstance(UsersBatchQueryDto, { ids }, opts));

it('쉼표 목록을 id 배열로 받는다', async () => {
  const a = randomUUID();
  const b = randomUUID();
  const dto = plainToInstance(UsersBatchQueryDto, { ids: `${a}, ${b}` }, opts);

  expect(dto.ids).toEqual([a, b]);
  expect(await validate(dto)).toHaveLength(0);
});

it('100명이 넘으면 거절한다', async () => {
  const ids = Array.from({ length: 101 }, () => randomUUID()).join(',');

  expect(await errorsOf(ids)).not.toHaveLength(0);
});

it('비었거나 id 가 아니면 거절한다', async () => {
  expect(await errorsOf('')).not.toHaveLength(0);
  expect(await errorsOf(undefined)).not.toHaveLength(0);
  expect(await errorsOf('nope')).not.toHaveLength(0);
});
