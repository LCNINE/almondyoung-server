import { randomUUID } from 'crypto';
import { BadRequestException } from '@nestjs/common';
import { createGlobalValidationPipe } from '../../../platform/http/validation-pipe';
import { HeldStockChangeDto } from './held-stock-change.dto';

function validate(change: Record<string, unknown>) {
  return createGlobalValidationPipe().transform(
    { variantId: randomUUID(), expected: {}, ...change },
    { type: 'body', metatype: HeldStockChangeDto },
  );
}

describe('HeldStockChangeDto', () => {
  it.each([
    ['바꾸는 값', {}],
    ['본 값', { links: [], policy: {}, expected: {} }],
    ['정책', { links: [], expected: { links: [] } }],
    ['연결', { policy: { discontinuing: true }, expected: { policy: { discontinuing: false } } }],
  ])('%s 은 빠져도 받는다', async (_name, change) => {
    await expect(validate(change)).resolves.toMatchObject(change);
  });

  it.each([
    ['policy', { policy: null }],
    ['links', { links: null }],
    ['expected', { expected: null }],
    ['expected.policy', { policy: { discontinuing: true }, expected: { policy: null } }],
    ['expected.links', { links: [], expected: { links: null } }],
  ])('%s 의 null 은 거절한다', async (_name, change) => {
    await expect(validate(change)).rejects.toBeInstanceOf(BadRequestException);
  });

  it('저장할 수 있는 만큼의 연결을 받는다', async () => {
    const links = Array.from({ length: 101 }, () => ({ skuId: randomUUID(), quantity: 1 }));

    await expect(validate({ links, expected: { links } })).resolves.toBeDefined();
  });
});
