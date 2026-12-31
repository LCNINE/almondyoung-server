/**
 * 네이버 읽기 점검 — 실제 주문을 읽기만 한다. DB·Kafka 에 닿지 않는다. 사용법은 README.md.
 * 🔴 읽기 전용을 켠다: 클라이언트가 조회 주소 목록 밖의 호출을 보내기 전에 throw 한다.
 */
process.env.NAVER_READ_ONLY = 'true';

import { mkdirSync, writeFileSync } from 'fs';
import { join, resolve } from 'path';
import { HttpService } from '@nestjs/axios';
import axios from 'axios';
import { NaverAuthService } from '../../../apps/channel-adapter/src/adapters/naver/clients/naver-auth.client';
import { NaverOrderClient } from '../../../apps/channel-adapter/src/adapters/naver/clients/naver-order.client';
import { NaverOrderSource } from '../../../apps/channel-adapter/src/services/order-collection/naver-order.source';
import { assertOutsideRepo } from '../coupang-rehearsal/repo-guard';
import { summarizeProductOrders } from './report';

function argValue(name: string): string | undefined {
  const prefix = `--${name}=`;
  return process.argv.find((arg) => arg.startsWith(prefix))?.slice(prefix.length);
}

/** 상세 조회 응답을 받는 즉시 파일로 남긴다 — 도중에 실패해도 그때까지 받은 것은 남는다. */
class RecordingNaverOrderClient extends NaverOrderClient {
  readonly details: unknown[] = [];

  constructor(
    http: HttpService,
    private readonly rawDir: string,
  ) {
    super(http, new NaverAuthService(http));
  }

  async getOrderDetails(productOrderIds: string[]): ReturnType<NaverOrderClient['getOrderDetails']> {
    const response = await super.getOrderDetails(productOrderIds);
    this.details.push(...(response.data ?? []));
    const file = `${String(this.details.length).padStart(5, '0')}.json`;
    writeFileSync(join(this.rawDir, file), `${JSON.stringify(response, null, 2)}\n`);
    return response;
  }
}

async function main(): Promise<void> {
  const out = argValue('out');
  const hours = Number(argValue('hours') ?? 24);
  if (!out || !Number.isFinite(hours) || hours <= 0) {
    console.error('사용법: index.ts --out=<레포 밖 디렉터리> [--hours=24]');
    process.exit(2);
  }
  assertOutsideRepo(out);
  const rawDir = join(resolve(out), 'raw');
  mkdirSync(rawDir, { recursive: true });

  const client = new RecordingNaverOrderClient(new HttpService(axios.create()), rawDir);
  const source = new NaverOrderSource(client);

  const { snapshots, fetchFailures } = await source.fetchOrdersInWindow(new Date(Date.now() - hours * 3_600_000));
  const report = summarizeProductOrders(client.details);
  const payment = snapshots.reduce<Record<string, number>>((tally, { paymentState }) => {
    tally[paymentState] = (tally[paymentState] ?? 0) + 1;
    return tally;
  }, {});

  console.log(
    JSON.stringify({ orders: snapshots.length, payment, failedOrders: fetchFailures.length, ...report }, null, 2),
  );
  console.log(`발주확인 안 된 주문(최근 7일): ${(await source.listUnacknowledged()).length}건`);
  console.log(`원 응답: ${rawDir} — 실제 고객 정보다. 확인이 끝나면 지운다.`);
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
