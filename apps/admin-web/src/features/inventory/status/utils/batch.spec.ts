import { runEach } from './batch';
import { StockError } from './stock-write';

const names = (name: string) => name;

it('하나가 실패해도 나머지를 끝까지 하고 이름과 이유를 모은다', async () => {
  const called: string[] = [];
  const result = await runEach(
    ['화이트', '블랙', '핑크', '그레이'],
    names,
    async (name) => {
      called.push(name);
      if (name === '화이트') throw new StockError('재고가 남아 있어요');
      if (name === '블랙') return { skip: '직배송 옵션이에요' };

      return 'done';
    }
  );

  expect(called).toEqual(['화이트', '블랙', '핑크', '그레이']);
  expect(result).toEqual({
    done: 2,
    failed: [{ name: '화이트', reason: '재고가 남아 있어요' }],
    skipped: [{ name: '블랙', reason: '직배송 옵션이에요' }],
  });
});

it('앞의 것이 끝난 뒤에 다음 것을 부른다', async () => {
  let running = 0;
  let most = 0;

  await runEach(['a', 'b', 'c'], names, async () => {
    running += 1;
    most = Math.max(most, running);
    await Promise.resolve();
    running -= 1;

    return 'done';
  });

  expect(most).toBe(1);
});
