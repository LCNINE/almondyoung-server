import { retryWhileBusy } from './http';
import type { Probe } from './judge';

const BUSY: Probe = { status: 409, body: { code: 'SKU_CREATION_BUSY', message: '다른 재고를 만드는 중' } };
const MADE: Probe = { status: 201, body: { id: 'sku-1' } };

function calls(answers: Probe[]) {
  const waits: number[] = [];
  let count = 0;
  const call = async () => {
    const answer = answers[Math.min(count, answers.length - 1)];

    count += 1;

    return answer;
  };
  const sleep = async (ms: number) => {
    waits.push(ms);
  };

  return { call, sleep, waits, count: () => count };
}

describe('재고 만들기가 바쁠 때 다시 부르기', () => {
  it('바쁘다는 거절이면 잠시 뒤 다시 부르고, 만들어지면 그 응답을 준다', async () => {
    const { call, sleep, waits, count } = calls([BUSY, BUSY, MADE]);

    await expect(retryWhileBusy(call, sleep)).resolves.toBe(MADE);
    expect(count()).toBe(3);
    expect(waits).toEqual([3000, 3000]);
  });

  it('네 번까지만 부르고 마지막 거절을 그대로 준다', async () => {
    const { call, sleep, count } = calls([BUSY]);

    await expect(retryWhileBusy(call, sleep)).resolves.toBe(BUSY);
    expect(count()).toBe(4);
  });

  it.each([
    ['다른 409', { status: 409, body: { code: 'SKU_NAME_TAKEN' } }],
    ['다른 실패', { status: 400, body: { message: '배송 프로필이 필요합니다' } }],
    ['글자 본문', { status: 409, body: 'conflict' }],
  ])('%s 는 다시 부르지 않는다', async (_name, answer) => {
    const { call, sleep, count } = calls([answer]);

    await expect(retryWhileBusy(call, sleep)).resolves.toBe(answer);
    expect(count()).toBe(1);
  });
});
