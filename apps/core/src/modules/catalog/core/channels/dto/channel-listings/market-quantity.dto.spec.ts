import { ArgumentMetadata, BadRequestException } from '@nestjs/common';
import { createGlobalValidationPipe } from '../../../../../../platform/http/validation-pipe';
import { MarketQuantityRequestDto } from './market-quantity.dto';

const pipe = createGlobalValidationPipe();
const meta: ArgumentMetadata = { type: 'body', metatype: MarketQuantityRequestDto, data: '' };
const parse = (value: unknown) => pipe.transform(value, meta) as Promise<MarketQuantityRequestDto>;
const item = { channelCode: 'naver', channelItemId: '1', quantity: 2 };

describe('MarketQuantityRequestDto', () => {
  it('아직 core 에 없는 마켓 주문을 받는다', async () => {
    await expect(parse({ channelCode: 'naver', pendingItems: [item] })).resolves.toMatchObject({
      channelCode: 'naver',
      pendingItems: [item],
    });
    await expect(parse({ channelCode: 'naver', pendingItems: [] })).resolves.toMatchObject({ pendingItems: [] });
  });

  it.each([
    ['pendingItems 를 빠뜨린다', { channelCode: 'naver' }],
    ['수량이 0', { channelCode: 'naver', pendingItems: [{ ...item, quantity: 0 }] }],
    ['수량이 소수', { channelCode: 'naver', pendingItems: [{ ...item, quantity: 1.5 }] }],
    ['상품 id 가 비었다', { channelCode: 'naver', pendingItems: [{ ...item, channelItemId: '' }] }],
    ['채널이 비었다', { channelCode: '', pendingItems: [] }],
  ])('거절: %s', async (_name, body) => {
    await expect(parse(body)).rejects.toThrow(BadRequestException);
  });
});
