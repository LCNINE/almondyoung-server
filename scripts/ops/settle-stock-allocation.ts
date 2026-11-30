/**
 * 재고 배정 일괄 맞추기 — 테넌트 core DB 하나의 «저장된 배정»(수요 줄의 확정 예약)을 `allocate` 결과에 맞춘다.
 * 재고 배정 2단계 배포 뒤 DB 마다 한 번, 판정자가 «다른 줄 0» 을 보일 때까지. 멱등.
 *
 * 하는 일 (--apply): 수요 줄이나 떠돌이 예약이 있는 모든 (창고, SKU) 키를 **키마다 트랜잭션 하나로** `StockAllocationSettler.settle` 한다.
 * 한 키가 잠금 다툼(409 STOCK_ALLOCATION_BUSY)·교착으로 실패해도 나머지를 계속하고, 실패한 키를 끝에 낸다(그 키만 다시 돌리면 된다).
 * 작업에 들어간 상자의 예약은 움직이지 않는다. 끝에 판정자를 DB 전체로 다시 돌려 남은 차이를 낸다.
 *
 * 기본은 dry-run — 판정자 요약만 낸다(한 행도 쓰지 않는다). 반드시 dry-run 을 먼저 본다.
 *
 *   DATABASE_URL=… npx tsx scripts/ops/settle-stock-allocation.ts            # dry-run
 *   DATABASE_URL=… npx tsx scripts/ops/settle-stock-allocation.ts --apply
 *
 * 테넌트마다 core 논리 DB 가 따로다 — 이 스크립트는 DATABASE_URL 하나가 가리키는 DB 하나만 다룬다. 테넌트마다 URL 을 바꿔 돌린다.
 * live 의 DATABASE_URL 은 `bash scripts/sellmate/run.sh <stage> …` 가 쓰는 탐색과 같은 방법으로 얻는다(터널 필요). 그 러너로 바로 돌려도 된다:
 *
 *   bash scripts/sellmate/run.sh live ../ops/settle-stock-allocation            # dry-run
 *   bash scripts/sellmate/run.sh live ../ops/settle-stock-allocation --apply
 *
 * 언제: 배포 뒤 한 번, 그리고 원장·예약을 앱 밖에서 직접 쓰는 스크립트(셀메이트 `sync-stock`·`close-shipped-shipments`·
 * 저녁 맞추기 `apply` 등)를 돌릴 때마다 그 뒤에 — 앱의 명령은 입력이 바뀌는 트랜잭션에서 맞추지만 그 스크립트들은 맞추지 않는다.
 * 실패 꼬리표에 `FULFILLMENT_INVARIANT_VIOLATION` 이 있으면 출고주문 불변식이 깨진 상자(셀메이트 출고 반영 뒤 닫히지 않은 상자)가
 * 그 키를 막은 것이다 — `close-shipped-shipments` 를 먼저 돌리고 다시 돌린다.
 * 실패한 키가 있거나 끝 판정이 0 이 아니면 exit code 1. 모르는 인자는 사용법을 찍고 exit 2.
 *
 * 연속 20키가 실패하면 멈춘다(터널·DB 가 끊긴 것이다) — 시도하지 않은 키 수를 알리고 exit 1. 이미 맞춘 키는 다시 돌려도 안전하다.
 * 출력에는 호스트·DB 이름이 섞이지 않게 오류를 짧은 꼬리표(코드·클래스 이름)로만 찍는다. 로컬에서 원인을 보려면 `DEBUG=1`.
 *
 * 생성 방식: 맞추기가 쓰는 의존성만 손으로 만든다(`close-sellmate-csv-inbound.ts` 선례). Nest 를 띄우지 않는다.
 */
import { randomUUID } from 'crypto';
import postgres from 'postgres';
import { drizzle } from 'drizzle-orm/postgres-js';
import { DbService } from '@app/db';
import { INVENTORY_STREAM } from '@packages/event-contracts/streams';
import { outboxPublisherFor } from '../../apps/core/src/modules/fulfillment/outbox/__support__/outbox-publisher.factory';
import { allocationSettlerFor } from '../../apps/core/src/modules/fulfillment/stock-allocation/__support__/settler-wiring';
import {
  DEFAULT_MAX_CONSECUTIVE_FAILURES,
  failureTagOf,
  FailedKey,
  StockAllocationBulkSettler,
} from '../../apps/core/src/modules/fulfillment/stock-allocation/allocation-bulk-settler';
import { StockAllocationJudge } from '../../apps/core/src/modules/fulfillment/stock-allocation/stock-allocation.judge';
import { DriftSummary } from '../../apps/core/src/modules/fulfillment/stock-allocation/allocation-diff';
import { ProductSellableQuantityService } from '../../apps/core/src/modules/inventory/product-sellable-quantity/services/product-sellable-quantity.service';
import { wmsSchema } from '../../apps/core/src/modules/inventory/schema/inventory.schema';
import { MetricsService } from '../../apps/core/src/modules/inventory/shared/services/metrics.service';
import { mergedSchema, MergedSchema } from '../../apps/core/src/platform/database/merged-schema';

const ARGS = process.argv.slice(2);
const APPLY = ARGS.includes('--apply');
const UNKNOWN_ARGS = ARGS.filter((arg) => arg !== '--apply');
const DEBUG = Boolean(process.env.DEBUG);
const TAG_KEYS_SHOWN = 10;
const PROGRESS_EVERY = 500;

function printSummary(label: string, summary: DriftSummary): void {
  console.log(`📋 ${label}`);
  console.log(
    `   잰 키 ${summary.checkedKeys}개 · 다른 키 ${summary.driftedKeys}개 · 다른 줄 ${summary.driftedLines}줄`,
  );
  console.log(
    `   잃는 상자 ${summary.shipmentsLosing}개(${summary.qtyLosing}) · 얻는 상자 ${summary.shipmentsGaining}개(${summary.qtyGaining})`,
  );
  console.log(`   가장 많이 바뀌는 키의 상자 ${summary.maxShipmentsPerKey}개`);
  console.log(`   떠돌이 예약 ${summary.strayReservations}건`);
}

/** 꼬리표마다 «꼬리표 × 건수» 한 줄 + 앞 10개 키. */
function printFailures(failedKeys: readonly FailedKey[]): void {
  const byTag = new Map<string, FailedKey[]>();
  for (const failed of failedKeys) byTag.set(failed.error, [...(byTag.get(failed.error) ?? []), failed]);
  for (const [tag, failed] of byTag) {
    console.log(`   ✗ ${tag} × ${failed.length}`);
    for (const key of failed.slice(0, TAG_KEYS_SHOWN)) console.log(`       창고 ${key.warehouseId} · SKU ${key.skuId}`);
    if (failed.length > TAG_KEYS_SHOWN) console.log(`       … 외 ${failed.length - TAG_KEYS_SHOWN}키`);
  }
}

async function main(): Promise<number> {
  if (UNKNOWN_ARGS.length > 0) {
    console.error(`모르는 인자: ${UNKNOWN_ARGS.join(' ')}`);
    console.error('사용법: DATABASE_URL=… npx tsx scripts/ops/settle-stock-allocation.ts [--apply]');
    return 2;
  }
  const url = process.env.DATABASE_URL;
  if (!url) {
    console.error('DATABASE_URL 필요 (core 논리 DB)');
    return 1;
  }

  // DbService 생성자는 tsx 에서 CJS interop 문제로 못 쓴다 — prototype 만 빌려 클라이언트를 주입한다(close-sellmate-csv-inbound.ts 와 같다).
  const client = postgres(url, { max: 4 });
  const dbService: DbService<MergedSchema> = Object.assign(Object.create(DbService.prototype), {
    _client: client,
    _db: drizzle(client, { schema: mergedSchema }),
  });
  // 스크립트 경계의 좁은 캐스팅: 맞추기·판정자의 타입은 DbService<wmsSchema> 이고 mergedSchema 는 그 상위집합이다.
  const wmsDb = dbService as unknown as DbService<typeof wmsSchema>;

  try {
    const sellable = new ProductSellableQuantityService(
      dbService,
      outboxPublisherFor(INVENTORY_STREAM, dbService as never),
    );
    const settler = allocationSettlerFor(wmsDb, sellable);
    const bulk = new StockAllocationBulkSettler(wmsDb, settler);
    // 게이지는 크론만 쓴다 — 스크립트는 `judge()` 만 부른다.
    const judge = new StockAllocationJudge(wmsDb, {} as MetricsService);

    console.log('대상 DB 1개');
    const before = await judge.judge();
    printSummary('판정 — 저장된 배정과 함수 결과', before);

    if (!APPLY) {
      console.log('\n🔍 DRY-RUN — DB 미반영. --apply 를 붙이면 맞춘다.');
      return 0;
    }

    const runId = `bulk-${randomUUID()}`;
    console.log(`\n▶ 맞추기 시작 (runId ${runId})`);
    let done = 0;
    const result = await bulk.settleAll(runId, {
      apply: true,
      onKey: () => {
        done++;
        if (done % PROGRESS_EVERY === 0) console.log(`   … ${done}키 맞춤`);
      },
    });
    console.log(
      `✅ 키 ${result.keys}개 · 바뀐 줄 ${result.changedLines}줄 · 푼 떠돌이 ${result.releasedStrays}건 · 실패한 키 ${result.failedKeys.length}개`,
    );
    printFailures(result.failedKeys);
    if (result.failedKeys.some((failed) => failed.error === 'FULFILLMENT_INVARIANT_VIOLATION')) {
      console.log(
        '\n👉 출고주문 불변식이 깨진 상자가 있다 — `close-shipped-shipments` 를 먼저 돌린 뒤 다시 --apply 한다' +
          '(셀메이트 출고 반영이 항목만 채우고 상자를 draft 로 둔 상태다. 어느 상자인지는 위에 찍힌 «재고 배정 맞추기: 상자 …» 오류 줄).',
      );
    }
    if (result.aborted) {
      console.log(
        `\n⛔ 연속 ${DEFAULT_MAX_CONSECUTIVE_FAILURES}키 실패로 멈춤 — 시도하지 않은 키 ${result.notAttempted}개. ` +
          '접속 상태를 확인하고 다시 돌린다(이미 맞춘 키는 다시 돌려도 안전하다). 원인 전체는 DEBUG=1 로 로컬에서 본다.',
      );
      return 1;
    }

    const after = await judge.judge();
    printSummary('다시 판정', after);
    const clean = after.driftedLines === 0 && after.strayReservations === 0;
    if (result.failedKeys.length > 0 || !clean) {
      console.log('\n⚠️ 아직 0 이 아니다 — 다시 --apply 로 돌린다(실패한 키·그 사이 생긴 차이만 움직인다).');
      return 1;
    }
    console.log('\n✅ 판정 차이 0');
    return 0;
  } finally {
    await dbService.onApplicationShutdown();
  }
}

main().then(
  (code) => process.exit(code),
  (err: unknown) => {
    // 접속 실패 메시지는 호스트·포트를 담는다 — 기본은 클래스 이름과 code 만 찍는다
    if (DEBUG) console.error('\n❌ 실패:', err instanceof Error ? (err.stack ?? err.message) : String(err));
    else console.error('\n❌ 실패:', failureTagOf(err), '(원인 전체는 DEBUG=1)');
    process.exit(1);
  },
);
