import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { BadRequestException } from '@nestjs/common';
import { createGlobalValidationPipe } from '../../../../../platform/http/validation-pipe';
import { ReservationOrderCandidatesQueryDto } from './order-candidates-query.dto';

function parse(input: Record<string, unknown>) {
  const query = plainToInstance(ReservationOrderCandidatesQueryDto, input);

  return { query, errors: validateSync(query) };
}

describe('ReservationOrderCandidatesQueryDto', () => {
  it('번호 양끝 공백을 제거하고 페이지 기본값을 준다', () => {
    const { query, errors } = parse({ orderNo: '  #003900  ' });

    expect(errors).toHaveLength(0);
    expect(query).toMatchObject({ orderNo: '#003900', limit: 20, offset: 0 });
  });

  it.each([
    { orderNo: ' ' },
    { orderNo: 'x'.repeat(256) },
    { orderNo: ['3900'] },
    { orderNo: '3900', limit: '0' },
    { orderNo: '3900', limit: '101' },
    { orderNo: '3900', limit: '1x' },
    { orderNo: '3900', offset: '-1' },
    { orderNo: '3900', offset: '10001' },
    { orderNo: '3900', offset: '1.5' },
  ])('빈값·길이·페이지 한도를 거절한다: %o', (input) => {
    expect(parse(input).errors.length).toBeGreaterThan(0);
  });

  it('유효한 페이지 입력을 숫자로 바꾼다', () => {
    const { query, errors } = parse({ orderNo: 'A-1', limit: '100', offset: '10000' });

    expect(errors).toHaveLength(0);
    expect(query).toMatchObject({ limit: 100, offset: 10000 });
  });

  it('실제 전역 검증 파이프에서 빈 번호와 페이지 초과를 400으로 거절한다', async () => {
    const pipe = createGlobalValidationPipe();
    const metadata = { type: 'query' as const, metatype: ReservationOrderCandidatesQueryDto };

    await expect(pipe.transform({ orderNo: '   ', limit: '101' }, metadata)).rejects.toThrow(BadRequestException);
    await expect(pipe.transform({ orderNo: ' #003900 ', limit: '20' }, metadata)).resolves.toMatchObject({
      orderNo: '#003900',
      limit: 20,
      offset: 0,
    });
  });
});
