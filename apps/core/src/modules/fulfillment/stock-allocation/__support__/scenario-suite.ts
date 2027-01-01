import * as postgres from 'postgres';
import { PostgresJsDatabase } from 'drizzle-orm/postgres-js';
import { DbTx, wmsSchema } from '../../../inventory/schema/inventory.schema';
import { inRollbackTx, makeDb } from '../../services/__support__';
import { OpOutcome, SCENARIO_OPS, ScenarioOp, ScenarioOpName } from './scenario-ops';
import { assertAllocationHolds, shapeOf, snapshotPinned, StepShape } from './scenario-invariants';
import { describeError, ScenarioWorld, seedScenarioWorld } from './scenario-world';
import { pickAny, randomOf } from './seeded-random';

/**
 * 재고 배정 무작위 시나리오 검사 — 이 묶음(배선)의 수용 기준이다 (설계 §4·§5).
 *
 * 실제 서비스로 주문·입고·차감·순위 변경·분할·출고 지시·취소 등을 무작위로 돌리고, 매 걸음 뒤
 * «저장된 배정 = 순수 함수의 결과»를 판정자로 확인한다. 동작은 `SCENARIO_OPS` 전부다 — 동작을 더하면 여기서도 돈다.
 * 실패 메시지의 씨앗·걸음·동작 이름으로 같은 걸음을 다시 만들 수 있다(`ALLOC_SCENARIO_SEEDS` 로 전체 씨앗 수를 줄여 돌린다).
 *
 * 한 파일로 돌리면 CI 에서 200초가 걸려 core DB 테스트 전체를 붙잡으므로 `allocation-scenarios-*.integration.spec.ts` 셋이 나눠 부른다.
 * 씨앗은 둘로만 나눈다 — 넷으로 나누면 동작마다 고르는 횟수가 적어 아래 «적용 하한»이 우연에 흔들린다.
 */
/** 씨앗을 나눠 도는 파일 수 */
const SCENARIO_PARTS = 2;
const SEEDS = seedCountOf(process.env.ALLOC_SCENARIO_SEEDS);
const STEPS = 30;
/** 스모크가 동작 하나를 시험할 세계 수와 세계마다 시도 수 */
const SMOKE_WORLDS = 6;
const SMOKE_TRIES = 4;

/**
 * 동작마다 «실제로 적용된 걸음 / 고른 걸음»의 하한(파일마다 그 씨앗을 합산). 거절·대상 없음이 대부분인 동작은
 * 매 걸음 아무것도 바꾸지 않은 채 판정자를 통과한다 — 그러면 이 검사는 그 경로를 맞추기에 이었다는 증거가 못 된다.
 * 기본 30%. 구조적으로 무리인 동작만 아래 표에 까닭과 함께 다른 하한을 둔다(0 은 안 된다).
 */
const DEFAULT_MIN_APPLIED = 0.3;
const MIN_APPLIED: Partial<Record<ScenarioOpName, number>> = {};

function seedCountOf(raw: string | undefined): number {
  if (raw === undefined) return 40;
  const count = Number(raw);
  if (!Number.isSafeInteger(count) || count < SCENARIO_PARTS) {
    throw new Error(
      `ALLOC_SCENARIO_SEEDS 는 ${SCENARIO_PARTS} 이상의 정수여야 한다(받은 값 ${JSON.stringify(raw)}) — 씨앗 없는 파일이 초록이 된다`,
    );
  }
  return count;
}

/** 동작 하나의 걸음 수 — 고름 = 대상 없음 + 거절 + 적용 */
interface OpTally {
  picked: number;
  notRun: number;
  rejected: number;
  applied: number;
  rejections: string[];
}

function tally(tallies: Map<string, OpTally>, name: string, outcome: OpOutcome): void {
  const entry = tallies.get(name) ?? { picked: 0, notRun: 0, rejected: 0, applied: 0, rejections: [] };
  entry.picked += 1;
  if (!outcome.ran) entry.notRun += 1;
  else if (outcome.rejection !== undefined) {
    entry.rejected += 1;
    if (entry.rejections.length < 5) entry.rejections.push(outcome.rejection.slice(0, 300));
  } else entry.applied += 1;
  tallies.set(name, entry);
}

const seedsOf = (part: number) =>
  Array.from({ length: SEEDS }, (_, index) => index + 1).filter(
    (seed) => seed % SCENARIO_PARTS === part % SCENARIO_PARTS,
  );

/** 동작을 돌린다. 도메인 거절이 아닌 예외는 맥락을 붙여 다시 던진다 — 예외 객체를 싣지 않고 문자열로 */
async function runOp(
  op: ScenarioOp,
  tx: DbTx,
  world: ScenarioWorld,
  random: () => number,
  context: string,
): Promise<OpOutcome> {
  try {
    return await op.run(tx, world, random);
  } catch (error) {
    throw new Error(`${context}: 도메인 거절이 아닌 예외 — ${describeError(error)}`);
  }
}

/** 씨앗을 `SCENARIO_PARTS` 로 나눈 몫 하나. `part` 는 1부터 */
export function describeScenarioSeeds(databaseUrl: string | undefined, part: number): void {
  (databaseUrl ? describe : describe.skip)(
    `재고 배정 무작위 시나리오 ${part}/${SCENARIO_PARTS} (DB integration)`,
    () => {
      jest.setTimeout(600_000);
      let client: postgres.Sql;
      let db: PostgresJsDatabase<typeof wmsSchema>;
      const shapes: StepShape[] = [];
      const tallies = new Map<string, OpTally>();

      beforeAll(() => {
        ({ sql: client, db } = makeDb(databaseUrl as string));
      });

      afterAll(async () => {
        await client.end();
      });

      it.each(seedsOf(part))('씨앗 %i — 매 걸음 저장된 배정이 함수 결과와 같다', async (seed) => {
        await inRollbackTx(db, async (tx) => {
          const random = randomOf(seed);
          const world = await seedScenarioWorld(tx, random);
          await assertAllocationHolds(tx, world, new Map(), `seed=${seed} step=출발`);
          for (let step = 0; step < STEPS; step += 1) {
            const before = await snapshotPinned(tx, world);
            const op = pickAny(SCENARIO_OPS, random);
            const context = `seed=${seed} step=${step} op=${op.name}`;
            const outcome = await runOp(op, tx, world, random, context);
            tally(tallies, op.name, outcome);
            if (outcome.ran) await assertAllocationHolds(tx, world, before, context, outcome.touchedShipmentIds);
            shapes.push(await shapeOf(tx, world));
          }
        });
      });

      it('동작마다 고른 걸음의 하한 이상이 실제로 적용됐다(거절·대상 없음이 대부분이 아니다)', () => {
        const problems: string[] = [];
        for (const { name } of SCENARIO_OPS) {
          const entry = tallies.get(name);
          if (!entry) {
            problems.push(`${name}: 한 번도 고르지 않았다`);
            continue;
          }
          const minimum = MIN_APPLIED[name] ?? DEFAULT_MIN_APPLIED;
          const rate = entry.applied / entry.picked;
          if (rate < minimum) {
            const { rejections, ...counts } = entry;
            problems.push(
              `${name}: 적용 ${(rate * 100).toFixed(1)}% < ${minimum * 100}% ${JSON.stringify(counts)}\n  거절 표본:\n  ${rejections.join('\n  ')}`,
            );
          }
        }
        if (problems.length > 0) throw new Error(problems.join('\n'));
      });

      it('만든 시나리오에 부족·순위 섞임·작업 중 상자가 충분히 들어 있다', () => {
        // 빈 세계로 통과하지 않게: 이 파일의 씨앗을 합쳐 부족 걸음 ≥ 20%, 고정분 있는 걸음 ≥ 10%, 순위가 섞인 걸음 ≥ 10%
        if (shapes.length === 0) throw new Error('씨앗 케이스가 먼저 돌아야 잴 수 있다');
        const ratio = (pick: (shape: StepShape) => boolean) => shapes.filter(pick).length / shapes.length;
        const measured = {
          steps: shapes.length,
          shortage: ratio((shape) => shape.shortage),
          pinned: ratio((shape) => shape.pinned),
          tierMix: ratio((shape) => shape.tierMix),
        };
        const description = JSON.stringify(measured);
        if (measured.shortage < 0.2) throw new Error(`부족 걸음이 20% 미만이다 ${description}`);
        if (measured.pinned < 0.1) throw new Error(`고정분 있는 걸음이 10% 미만이다 ${description}`);
        if (measured.tierMix < 0.1) throw new Error(`순위가 섞인 걸음이 10% 미만이다 ${description}`);
      });
    },
  );
}

export function describeScenarioOps(databaseUrl: string | undefined): void {
  (databaseUrl ? describe : describe.skip)('재고 배정 시나리오의 동작들 (DB integration)', () => {
    jest.setTimeout(600_000);
    let client: postgres.Sql;
    let db: PostgresJsDatabase<typeof wmsSchema>;

    beforeAll(() => {
      ({ sql: client, db } = makeDb(databaseUrl as string));
    });

    afterAll(async () => {
      await client.end();
    });

    /**
     * 동작마다 한 번 — 판정자 확인 없이 «도메인 거절이 아닌 예외 없이, 한 번은 거절되지 않고 실제로 돈다»까지만 본다.
     */
    it.each(SCENARIO_OPS.map((op) => [op.name, op] as const))(
      '동작 %s — 던지지 않고 한 번은 실제로 돈다',
      async (name, op) => {
        await inRollbackTx(db, async (tx) => {
          const tries: string[] = [];
          for (let worldNo = 1; worldNo <= SMOKE_WORLDS; worldNo += 1) {
            const random = randomOf(10_000 + worldNo);
            const world = await seedScenarioWorld(tx, random);
            for (let tryNo = 0; tryNo < SMOKE_TRIES; tryNo += 1) {
              const outcome = await runOp(op, tx, world, random, `smoke op=${name} world=${worldNo} try=${tryNo}`);
              if (outcome.ran && !outcome.rejection) return;
              tries.push(outcome.ran ? `거절 ${outcome.rejection}` : '대상 없음');
            }
          }
          throw new Error(`동작 ${name} 이 한 번도 거절 없이 돌지 않았다:\n${tries.join('\n')}`);
        });
      },
    );
  });
}
