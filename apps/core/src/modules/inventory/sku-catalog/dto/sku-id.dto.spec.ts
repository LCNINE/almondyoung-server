import { randomUUID } from 'crypto';
import { createGlobalValidationPipe } from '../../../../platform/http/validation-pipe';
import { CreateSkuDto } from './create-sku.dto';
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
