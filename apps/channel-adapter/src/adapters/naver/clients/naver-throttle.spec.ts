import { NaverThrottle } from './naver-throttle';

describe('NaverThrottle', () => {
  function setup() {
    let clock = 0;
    const throttle = new NaverThrottle(
      2,
      () => clock,
      async (ms) => {
        clock += ms;
      },
    );
    return { throttle, elapsed: () => clock };
  }

  it('같은 API 는 어느 1초에도 두 번까지만 내보낸다', async () => {
    const { throttle, elapsed } = setup();
    const startedAt: number[] = [];
    for (let i = 0; i < 5; i++) {
      await throttle.acquire('GET /a');
      startedAt.push(elapsed());
    }
    expect(startedAt).toEqual([0, 0, 1000, 1000, 2000]);
  });

  it('한도는 API 마다 따로다', async () => {
    const { throttle, elapsed } = setup();
    for (const api of ['GET /a', 'GET /a', 'POST /b', 'POST /b']) await throttle.acquire(api);
    expect(elapsed()).toBe(0);
  });
});
