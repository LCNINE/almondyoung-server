import { ArgumentMetadata, BadRequestException } from '@nestjs/common';
import { createGlobalValidationPipe } from '../../../platform/http/validation-pipe';
import { LocationLabelsRequestDto, SkuLabelsRequestDto } from './inventory-labels.dto';

const pipe = createGlobalValidationPipe();
const meta = (metatype: ArgumentMetadata['metatype']): ArgumentMetadata => ({ type: 'body', metatype, data: '' });
const ID = '11111111-1111-4111-8111-111111111111';

/** 배포와 같은 파이프가 거절할 때 화면(웹·앱)에 나갈 문구 — 전역 필터는 message 배열의 첫 줄을 쓴다. */
async function rejection(value: unknown, metatype: ArgumentMetadata['metatype']): Promise<string[]> {
  try {
    await pipe.transform(value, meta(metatype));
  } catch (e) {
    if (e instanceof BadRequestException) return (e.getResponse() as { message: string[] }).message;
    throw e;
  }
  throw new Error('rejected 를 기대했다');
}

describe('라벨 요청 DTO 거절 문구', () => {
  it('장수 201 은 DTO 를 지나 묶음 검사가 접두 없는 문구로 판정한다', async () => {
    const dto = (await pipe.transform({ size: '50x30', items: [{ skuId: ID, copies: 201 }] }, meta(SkuLabelsRequestDto))) as SkuLabelsRequestDto;
    expect(dto.items[0].copies).toBe(201);
  });

  it.each([0, 1.5])('장수 %p 는 DTO 에서 상한 문구로 거절한다', async (copies) => {
    const messages = await rejection({ size: '50x30', items: [{ skuId: ID, copies }] }, SkuLabelsRequestDto);
    expect(messages).toHaveLength(1);
    expect(messages[0]).toContain('라벨 장수는 1~200 사이여야 합니다.');
  });

  it('항목이 500개를 넘으면 한 번 상한 문구로 거절한다', async () => {
    const items = Array.from({ length: 501 }, () => ({ skuId: ID, copies: 1 }));
    expect(await rejection({ size: '50x30', items }, SkuLabelsRequestDto)).toEqual(['한 번에 500장까지 찍을 수 있습니다.']);
  });

  it('로케이션 501개도 같은 문구로 거절한다', async () => {
    const locationIds = Array.from({ length: 501 }, () => ID);
    expect(await rejection({ locationIds }, LocationLabelsRequestDto)).toEqual(['한 번에 500장까지 찍을 수 있습니다.']);
  });

  it('format 을 보내지 않는 앱 요청은 그대로 받는다', async () => {
    const dto = (await pipe.transform({ size: '30x10', items: [{ skuId: ID, copies: 200 }] }, meta(SkuLabelsRequestDto))) as SkuLabelsRequestDto;
    expect(dto.format).toBeUndefined();
    expect(dto.items[0].copies).toBe(200);
  });
});
