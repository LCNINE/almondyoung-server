import { ArgumentMetadata, BadRequestException } from '@nestjs/common';
import { createGlobalValidationPipe } from '../../../../../../platform/http/validation-pipe';
import { ChannelVariantListQueryDto } from './channel-variant-list.dto';

const pipe = createGlobalValidationPipe();
const meta: ArgumentMetadata = { type: 'query', metatype: ChannelVariantListQueryDto, data: '' };
const CHANNEL = '0193a3e2-7c1f-7000-8000-000000000001';

async function parse(value: Record<string, string>) {
  return (await pipe.transform(value, meta)) as ChannelVariantListQueryDto;
}

describe('ChannelVariantListQueryDto', () => {
  it('판매 채널만 주면 기본값으로 채운다', async () => {
    const dto = await parse({ salesChannelId: CHANNEL });

    expect(dto).toMatchObject({
      salesChannelId: CHANNEL,
      linkStatus: 'all',
      exposure: 'all',
      soldOut: 'all',
      sort: 'product_name',
      limit: 50,
      offset: 0,
    });
    expect(dto.inStockOnly).toBeUndefined();
  });

  it('쿼리 문자열을 숫자·불리언으로 바꾼다', async () => {
    const dto = await parse({ salesChannelId: CHANNEL, inStockOnly: 'true', limit: '20', offset: '40' });

    expect(dto.inStockOnly).toBe(true);
    expect(dto.limit).toBe(20);
    expect(dto.offset).toBe(40);
  });

  it('판매 채널이 없으면 거절한다', async () => {
    await expect(parse({})).rejects.toBeInstanceOf(BadRequestException);
  });

  it('한 번에 200개를 넘게 달라면 거절한다', async () => {
    await expect(parse({ salesChannelId: CHANNEL, limit: '201' })).rejects.toBeInstanceOf(BadRequestException);
  });

  it('정해진 값 밖의 연결 상태·키워드 종류는 거절한다', async () => {
    await expect(parse({ salesChannelId: CHANNEL, linkStatus: 'maybe' })).rejects.toBeInstanceOf(BadRequestException);
    await expect(parse({ salesChannelId: CHANNEL, keywordType: 'memo' })).rejects.toBeInstanceOf(BadRequestException);
  });

  it('달력에 없는 날짜는 거절한다', async () => {
    await expect(parse({ salesChannelId: CHANNEL, createdFrom: '2026-99-01' })).rejects.toBeInstanceOf(
      BadRequestException,
    );
    await expect(parse({ salesChannelId: CHANNEL, createdTo: '2026-02-30' })).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it('날짜는 YYYY-MM-DD 만 받는다', async () => {
    await expect(parse({ salesChannelId: CHANNEL, createdFrom: '2026/12/01' })).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });
});
