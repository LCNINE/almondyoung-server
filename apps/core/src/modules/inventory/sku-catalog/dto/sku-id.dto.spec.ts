import { randomUUID } from 'crypto';
import { BadRequestException } from '@nestjs/common';
import { createGlobalValidationPipe } from '../../../../platform/http/validation-pipe';
import { CreateSkuDto, NewStockSkuDto } from './create-sku.dto';
import { UpdateSkuDto } from './update-sku.dto';

describe('재고 번호를 받지 않는 요청', () => {
  it.each([
    ['재고 만들기', CreateSkuDto],
    ['재고 고치기', UpdateSkuDto],
  ])('%s 에 번호를 적어 보내도 버린다', async (_name, metatype) => {
    const body = { id: randomUUID(), name: '새 재고' };
    const dto = await createGlobalValidationPipe().transform(body, { type: 'body', metatype });

    expect(dto).toMatchObject({ name: '새 재고' });
    expect(dto).not.toHaveProperty('id');
  });
});

describe('재고 이름의 길이', () => {
  it.each([
    ['재고 만들기', CreateSkuDto],
    ['번호를 정한 새 재고', NewStockSkuDto],
    ['재고 고치기', UpdateSkuDto],
  ])('%s 는 255자까지 받고 더 길면 400 으로 거절한다', async (_name, metatype) => {
    const send = (length: number) =>
      createGlobalValidationPipe().transform({ name: '가'.repeat(length) }, { type: 'body', metatype });

    await expect(send(255)).resolves.toMatchObject({ name: '가'.repeat(255) });
    await expect(send(256)).rejects.toBeInstanceOf(BadRequestException);
  });
});
