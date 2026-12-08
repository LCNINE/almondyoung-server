import { MutationObserver, QueryObserver } from '@tanstack/react-query';
import { makeQueryClient } from './query-provider';

it('저장이 끝나면 사이드바 숫자 쿼리만 다시 부른다', async () => {
  const client = makeQueryClient();
  const counts = { menu: 0, other: 0 };

  const watch = (key: 'menu' | 'other') =>
    new QueryObserver(client, {
      queryKey: [key],
      queryFn: () => ++counts[key],
      meta: key === 'menu' ? { menuCount: true } : undefined,
    }).subscribe(() => {});

  const stops = [watch('menu'), watch('other')];

  await new Promise((r) => setTimeout(r, 0));
  await new MutationObserver(client, { mutationFn: async () => 'ok' }).mutate();
  await new Promise((r) => setTimeout(r, 0));

  expect(counts).toEqual({ menu: 2, other: 1 });

  stops.forEach((stop) => stop());
  client.clear();
});
