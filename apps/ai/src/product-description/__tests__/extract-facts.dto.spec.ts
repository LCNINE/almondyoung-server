import 'reflect-metadata';
import { ValidationPipe } from '@nestjs/common';
import { ExtractFactsDto } from '../dto/extract-facts.dto';

const pipe = new ValidationPipe({ whitelist: true, transform: true });
const read = (body: object): Promise<ExtractFactsDto> =>
  pipe.transform(body, { type: 'body', metatype: ExtractFactsDto });

describe('ExtractFactsDto', () => {
  it('상품명과 순서를 받고, 모르는 칸은 버린다', async () => {
    const body = { fileIds: ['a'], productName: '브러쉬', startOrder: 8 };

    expect({ ...(await read({ ...body, other: 1 })) }).toEqual(body);
  });

  it('옛 화면의 요청을 받는다', async () => {
    expect((await read({ fileIds: ['a'] })).startOrder).toBeUndefined();
  });

  it.each([-1, 1.5, '8'])('순서가 0 이상의 정수가 아니면 거절한다: %p', async (startOrder) => {
    await expect(read({ fileIds: ['a'], startOrder })).rejects.toThrow();
  });
});
