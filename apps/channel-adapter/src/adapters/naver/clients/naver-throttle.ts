/**
 * 네이버 호출 속도 제한 — **API 마다** 초당 N회. 한도는 애플리케이션별·API별 초당 2회다(commerce-api discussions/6·3922).
 */
const WINDOW_MS = 1000;

export class NaverThrottle {
  private readonly startsByApi = new Map<string, number[]>();

  constructor(
    private readonly perSecond: number,
    private readonly now: () => number = Date.now,
    private readonly sleep: (ms: number) => Promise<void> = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  ) {}

  async acquire(api: string): Promise<void> {
    for (;;) {
      const now = this.now();
      const recent = (this.startsByApi.get(api) ?? []).filter((start) => start > now - WINDOW_MS);
      this.startsByApi.set(api, recent);
      if (recent.length < this.perSecond) {
        recent.push(now);
        return;
      }
      await this.sleep(recent[0] + WINDOW_MS - now);
    }
  }

  /** 429 를 받은 뒤 쉬는 시간. 플랫폼 전체가 붐비면 허용량 안에서도 429 가 난다(discussions/3922). */
  async backoff(attempt: number): Promise<void> {
    await this.sleep(WINDOW_MS * attempt);
  }
}

export const naverThrottle = new NaverThrottle(2);
