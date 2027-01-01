import { createGlobalValidationPipe } from '../../../../platform/http/validation-pipe';
import { ListCustomerReturnsQueryDto } from './list-customer-returns.dto';

describe('ListCustomerReturnsQueryDto', () => {
  const pipe = createGlobalValidationPipe();
  const parse = (query: object): Promise<unknown> =>
    pipe.transform(query, { type: 'query', metatype: ListCustomerReturnsQueryDto });

  it.each(['receiving', 'processed', 'open', 'attention', 'closed', 'all'])('bucket=%s 를 받는다', async (bucket) => {
    expect(await parse({ bucket })).toMatchObject({ bucket });
  });

  it('bucket 을 안 보내면 open 이다', async () => {
    expect(await parse({})).toMatchObject({ bucket: 'open' });
  });

  it.each(['return', 'exchange'])('kind=%s 와 요청일을 받는다', async (kind) => {
    expect(await parse({ kind, requestedFrom: '2026-12-01' })).toMatchObject({ kind, requestedFrom: '2026-12-01' });
  });

  it.each([
    { bucket: 'foo' },
    { kind: 'foo' },
    { requestedFrom: '2026-02-30' },
    { requestedFrom: '12-01' },
    { requestedFrom: '2026-12-01T00:00:00+09:00' },
  ])('%p 는 400 이다', async (query) => {
    await expect(parse(query)).rejects.toHaveProperty('status', 400);
  });
});
