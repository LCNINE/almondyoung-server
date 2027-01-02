/**
 * 셀메이트 재고상품 → core(SKU / SKU 그룹) 마이그레이션 스크립트
 *
 * 셀메이트 모델            core(inventory) 모델
 * ─────────────            ────────────────────
 * 상품(옵션 있음)   ──►  sku_group   (code=상품코드 또는 sm-{상품일련번호}, name=상품명)
 *   └ 품목           ──►  sku         (code=옵션정보일련번호, option_key=옵션명, group_id=그룹)
 * 상품(옵션 없음)   ──►  sku 1개      (그룹 없이, code=옵션정보일련번호)
 *
 * ⚠️ 옵션 묶음의 신뢰 키는 "상품일련번호" 다. 셀메이트 "상품코드" 는 빈 경우가 있고(개발팀 양식에서 확인),
 *    그때 itemCode 로 대체하면 한 상품의 옵션들이 제각각 분리돼 버린다. 그래서 상품 정체성은
 *    상품일련번호 우선, 없으면 상품코드 순으로 잡는다. 둘 다 비면 데이터 오류로 보고 중단한다.
 *
 * 입력: 셀메이트 "재고관리 > 재고 현황 목록 > 엑셀 다운로드"(개발팀 데이터 내보내기용/기본 양식).
 *       확장자는 .xls 지만 실제로는 HTML 테이블+EUC-KR 인데 parse.ts 가 알아서 읽는다.
 *
 * 재실행 가능(idempotent): code 기준 upsert 라 같은 파일을 여러 번 돌려도 중복이 안 생기고
 * 추가분/변경분만 반영된다. 재고 수량은 여기서 안 건드린다 → sync-stock.ts 담당.
 * 다른 SKU 가 이미 쓰는 이름의 행은 가져오지 않고 목록으로 알린다. 이름이 그대로인 기존 SKU 는 다시 가져온다.
 * 전체 반영은 단일 트랜잭션이라 중간 실패 시 전부 롤백된다(부분 반영 없음).
 *
 * ── 실행 ─────────────────────────────────────────────────────────────────────
 *   # 1) dry-run: 헤더 감지 + 파싱 결과만 확인 (DB 안 건드림)
 *   DRY_RUN=1 npx tsx scripts/sellmate/import-products.ts ~/Downloads/stk_stockList_*.xls
 *
 *   # 2) 폴더를 주면 안의 모든 xls/csv/xlsx 처리
 *   DRY_RUN=1 npx tsx scripts/sellmate/import-products.ts apps/core/tmp/
 *
 *   # 3) 매핑이 맞으면 실제 반영
 *   DATABASE_URL=postgres://... npx tsx scripts/sellmate/import-products.ts apps/core/tmp/
 *
 * ── 환경변수 ─────────────────────────────────────────────────────────────────
 *   DATABASE_URL        core 논리 DB 접속 문자열 (실제 반영 시 필수)
 *   DRY_RUN=1           DB 쓰기 없이 헤더 감지 + 샘플 + 통계만 출력
 *   SELLMATE_ENCODING   HTML-xls 인코딩 (기본 euc-kr)
 *   COL_PRODUCT_CODE / COL_PRODUCT_SERIAL / COL_PRODUCT_NAME / COL_ITEM_CODE / COL_OPTION_NAME / COL_BARCODE / COL_BARCODE2
 *                       자동감지가 틀렸을 때 해당 "헤더 이름" 직접 지정
 *
 * ⚠️ 원시 SQL 로 skus 에 넣으므로 배송 프로필 필수 규칙(SkuCatalogManager, #923)을 우회한다 — 셀메이트 폐기와 함께 사라질 경로.
 *    그래서 프로필이 빈 SKU 에는 가장 먼저 만든 자가출고 배송 프로필을 넣는다. 비어 있으면 계획 확정이 전부 막힌다.
 */
import * as path from 'path';
import * as fs from 'fs';
import postgres, { Sql } from 'postgres';
import { readRows, detectColumns } from './parse';
import { excludedReason } from './excluded';
import { unwrapFormula } from './formula-barcodes-plan';
import { skuNameKey } from '../../apps/core/src/modules/inventory/sku-catalog/sku-name-key';
import { planSecondaryBarcodes, type Barcode2Plan, type Barcode2Want } from './barcode2-plan';

// 셀메이트 헤더 후보. 실제 양식 헤더(2026-06 개발팀 데이터 내보내기용) 기준으로 확정.
const COLUMN_CANDIDATES = {
  // 상품 단위(사람이 보는 코드). 빈 경우가 있어 그룹 키로 단독 신뢰하지 않는다.
  productCode: ['상품코드', '자체상품코드'],
  // 상품 단위 진짜 고유키(항상 채워짐) → 옵션 묶음의 1차 기준.
  productSerial: ['상품일련번호'],
  productName: ['상품명', '인쇄용상품명', '상품명(서식)'],
  // 품목(옵션) 단위 고유키. 옵션코드는 비어있는 경우가 많아 "옵션정보일련번호" 우선.
  itemCode: ['옵션정보일련번호', '옵션코드', '품목코드', '판매처옵션코드'],
  optionName: ['옵션명', '사입옵션명'],
  barcode: ['바코드번호(서식)', '바코드번호', '바코드번호2(서식)'],
  // 보조 바코드(#1356). 대표 바코드 규칙과 별개로, 있으면 is_primary=false 로 넣는다.
  barcode2: ['바코드번호2'],
} as const;

type LogicalField = keyof typeof COLUMN_CANDIDATES;

const OVERRIDES: Partial<Record<LogicalField, string | undefined>> = {
  productCode: process.env.COL_PRODUCT_CODE,
  productSerial: process.env.COL_PRODUCT_SERIAL,
  productName: process.env.COL_PRODUCT_NAME,
  itemCode: process.env.COL_ITEM_CODE,
  optionName: process.env.COL_OPTION_NAME,
  barcode: process.env.COL_BARCODE,
  barcode2: process.env.COL_BARCODE2,
};

const DRY_RUN = process.env.DRY_RUN === '1' || process.env.DRY_RUN === 'true';

// 셀메이트는 옵션 없는 상품의 옵션명을 빈값이 아니라 "단일상품" 으로 채운다 → 옵션 없음으로 취급.
const SINGLE_OPTION_SENTINELS = new Set(['단일상품', '단일옵션', '없음']);

export type ParsedItem = {
  productCode: string;
  productSerial: string;
  productName: string;
  itemCode: string;
  optionName: string;
  barcode: string;
  /** 셀메이트 바코드번호2. 빈 문자열 = 없음. */
  barcode2: string;
  /** 진단용: 원본 행 번호(1-base, 헤더 제외) */
  rowNumber: number;
  file: string;
};

export function parseFile(rows: string[][], file: string, quiet = false): ParsedItem[] {
  if (rows.length < 2) return [];
  const header = rows[0];
  const cols = detectColumns(header, COLUMN_CANDIDATES, OVERRIDES);

  if (!quiet) {
    console.log(`\n📄 ${path.basename(file)} — 감지된 열 매핑:`);
    for (const field of Object.keys(COLUMN_CANDIDATES) as LogicalField[]) {
      const idx = cols[field];
      console.log(`   ${field.padEnd(13)} → [${idx}] "${idx >= 0 ? header[idx] : '(없음)'}"`);
    }
  }

  if (cols.itemCode < 0) {
    throw new Error(
      `[${path.basename(file)}] 품목 고유키 열(옵션정보일련번호)을 못 찾았습니다.\n` +
        `   헤더: ${header.join(' | ')}\n` +
        `   → COL_ITEM_CODE="실제헤더이름" 으로 지정하세요.`,
    );
  }
  if (cols.productSerial < 0 && cols.productCode < 0) {
    throw new Error(
      `[${path.basename(file)}] 상품 식별 열(상품일련번호/상품코드)을 둘 다 못 찾았습니다.\n` +
        `   헤더: ${header.join(' | ')}\n` +
        `   → COL_PRODUCT_SERIAL 또는 COL_PRODUCT_CODE 로 지정하세요.`,
    );
  }

  const get = (row: string[], idx: number) => (idx >= 0 ? (row[idx] ?? '').toString().trim() : '');

  const items: ParsedItem[] = [];
  const skipped = new Map<string, number>();
  for (let i = 1; i < rows.length; i++) {
    const row = rows[i];
    const itemCode = get(row, cols.itemCode);
    if (!itemCode) continue;
    // 동기화 금지 상품(excluded.ts)은 SKU 등록부터 막는다 — SKU 가 없으면 sync-stock 도 손댈 게 없다.
    const excluded = excludedReason(get(row, cols.productSerial), get(row, cols.productName));
    if (excluded) {
      skipped.set(excluded, (skipped.get(excluded) ?? 0) + 1);
      continue;
    }
    let optionName = get(row, cols.optionName);
    if (SINGLE_OPTION_SENTINELS.has(optionName)) optionName = '';
    items.push({
      productCode: get(row, cols.productCode),
      productSerial: get(row, cols.productSerial),
      productName: get(row, cols.productName),
      itemCode,
      optionName,
      barcode: unwrapFormula(get(row, cols.barcode)),
      barcode2: unwrapFormula(get(row, cols.barcode2)),
      rowNumber: i,
      file: path.basename(file),
    });
  }
  for (const [reason, count] of skipped) console.log(`   ⛔ 등록 제외 ${count}행 — ${reason}`);
  return items;
}

export type Group = { code: string; name: string };
export type Sku = {
  code: string;
  name: string;
  optionKey: string | null;
  groupCode: string | null;
  barcode: string;
  barcode2: string;
};
export type Plan = { groups: Group[]; skus: Sku[]; invalid: ParsedItem[] };

/** 상품 정체성 키: 상품일련번호 우선, 없으면 상품코드. 둘 다 없으면 null(=오류 행). */
function productIdentity(it: ParsedItem): string | null {
  if (it.productSerial) return `serial:${it.productSerial}`;
  if (it.productCode) return `code:${it.productCode}`;
  return null;
}

/** 그룹/SKU 의 안정적인 code: 상품코드가 있으면 그대로, 없으면 sm-{상품일련번호}. */
function groupCodeOf(it: ParsedItem): string {
  if (it.productCode) return it.productCode;
  return `sm-${it.productSerial}`;
}

/**
 * 이미 itemCode 로 dedup 된 품목 배열을 받아 그룹/SKU 계획을 만든다.
 * 옵션 여부는 "같은 상품에 속한 서로 다른 품목 수 > 1" 또는 "옵션명이 있음" 으로 판정한다.
 * (dedup 을 먼저 했으므로 group.length 가 곧 고유 품목 수다 — 같은 파일 중복으로 옵션상품이
 *  되는 사고를 막는다.)
 */
export function buildPlan(dedupedItems: ParsedItem[]): Plan {
  const invalid: ParsedItem[] = [];
  const byProduct = new Map<string, ParsedItem[]>();
  for (const it of dedupedItems) {
    const id = productIdentity(it);
    if (!id) {
      invalid.push(it);
      continue;
    }
    const arr = byProduct.get(id) ?? [];
    arr.push(it);
    byProduct.set(id, arr);
  }

  const groups: Group[] = [];
  const skus: Sku[] = [];

  for (const [, group] of byProduct) {
    const distinctItemCodes = new Set(group.map((g) => g.itemCode)).size;
    const hasOptions = distinctItemCodes > 1 || group.some((g) => g.optionName);
    const code = groupCodeOf(group[0]);
    const productName = group[0].productName || code;

    if (hasOptions) {
      groups.push({ code, name: productName });
      for (const it of group) {
        skus.push({
          code: it.itemCode,
          name: it.optionName ? `${productName} [${it.optionName}]` : productName,
          optionKey: it.optionName || null,
          groupCode: code,
          barcode: it.barcode,
          barcode2: it.barcode2,
        });
      }
    } else {
      const it = group[0];
      skus.push({
        code: it.itemCode,
        name: productName,
        optionKey: null,
        groupCode: null,
        barcode: it.barcode,
        barcode2: it.barcode2,
      });
    }
  }

  return { groups, skus, invalid };
}

/** 파일 간 같은 itemCode 중복 제거(마지막 값 우선). 옵션 판정 전에 반드시 먼저 수행한다. */
export function dedupeByItemCode(items: ParsedItem[]): ParsedItem[] {
  const byItem = new Map<string, ParsedItem>();
  for (const it of items) byItem.set(it.itemCode, it);
  return [...byItem.values()];
}

type StoredSku = { code: string; name: string };
export type TakenName = StoredSku & { ownerCode: string };

export function splitTakenNames(
  { groups, skus }: Pick<Plan, 'groups' | 'skus'>,
  stored: readonly StoredSku[],
): Pick<Plan, 'groups' | 'skus'> & { taken: TakenName[] } {
  const storedKeyByCode = new Map(stored.map(({ code, name }) => [code, skuNameKey(name)]));
  const ownerByKey = new Map(stored.map(({ code, name }) => [skuNameKey(name), code]));
  const taken: TakenName[] = [];

  const kept = skus.filter(({ code, name }) => {
    const key = skuNameKey(name);
    const ownerCode = ownerByKey.get(key);

    if (ownerCode === undefined) {
      ownerByKey.set(key, code);

      return true;
    }

    if (ownerCode === code || storedKeyByCode.get(code) === key) {
      return true;
    }

    taken.push({ code, name, ownerCode });

    return false;
  });
  const keptGroups = new Set(kept.map(({ groupCode }) => groupCode));

  return { groups: groups.filter(({ code }) => keptGroups.has(code)), skus: kept, taken };
}

/** 재고 만들기 화면과 같은 잠금을 잡아, 확인한 뒤 쓰는 동안 같은 이름이 생기지 않게 한다. */
export async function dropTakenNames(tx: Sql, plan: Pick<Plan, 'groups' | 'skus'>) {
  await tx`SELECT pg_advisory_xact_lock(hashtext('sku-catalog:create'))`;
  const stored = await tx<StoredSku[]>`SELECT code, name FROM skus WHERE is_deleted = false`;

  return splitTakenNames(plan, stored);
}

async function main() {
  const target = process.argv[2];
  if (!target) {
    console.error('사용법: npx tsx scripts/sellmate/import-products.ts <파일 또는 폴더경로>');
    process.exit(1);
  }

  const stat = fs.statSync(target);
  const files = stat.isDirectory()
    ? fs
        .readdirSync(target)
        .filter((f) => ['.csv', '.xlsx', '.xls'].includes(path.extname(f).toLowerCase()))
        .sort((a, b) => a.localeCompare(b)) // 파일명(타임스탬프 포함) 오름차순 → 마지막=최신 결정적
        .map((f) => path.join(target, f))
    : [target];
  if (files.length === 0) {
    console.error(`처리할 xls/csv/xlsx 파일이 없습니다: ${target}`);
    process.exit(1);
  }
  console.log(`📂 처리 대상 ${files.length}개:\n   ${files.map((f) => path.basename(f)).join('\n   ')}`);

  const allItems: ParsedItem[] = [];
  for (const file of files) {
    const rows = await readRows(file);
    const items = parseFile(rows, file);
    console.log(`   → ${items.length}개 품목 파싱`);
    allItems.push(...items);
  }

  const deduped = dedupeByItemCode(allItems);
  if (deduped.length !== allItems.length) {
    console.log(`ℹ️  파일 간 중복 itemCode ${allItems.length - deduped.length}건 제거(마지막 파일 우선).`);
  }

  const plan = buildPlan(deduped);
  const { invalid } = plan;

  if (invalid.length) {
    console.error(`\n❌ 상품일련번호·상품코드가 둘 다 빈 행 ${invalid.length}건 — 그룹을 못 잡습니다. 원본 확인 필요:`);
    for (const it of invalid.slice(0, 20)) {
      console.error(`   ${it.file} 행${it.rowNumber}: itemCode=${it.itemCode} name="${it.productName}"`);
    }
    process.exit(1);
  }

  console.log(`\n📊 집계: SKU 그룹 ${plan.groups.length}개, SKU ${plan.skus.length}개 (단독 SKU 포함)`);

  if (DRY_RUN) {
    console.log('\n🔎 [DRY-RUN] 샘플 8개 SKU:');
    for (const s of plan.skus.slice(0, 8)) {
      console.log(
        `   code=${s.code} | name="${s.name}" | option=${s.optionKey ?? '-'} | group=${s.groupCode ?? '(단독)'} | barcode=${s.barcode || '(없음)'} | barcode2=${s.barcode2 || '(없음)'}`,
      );
    }
    console.log('\n✅ DRY-RUN 종료 — DB 미반영. 매핑이 맞으면 DRY_RUN 빼고 DATABASE_URL 주고 재실행.');
    return;
  }

  const DATABASE_URL = process.env.DATABASE_URL;
  if (!DATABASE_URL) {
    console.error('DATABASE_URL 환경변수가 필요합니다 (core 논리 DB).');
    process.exit(1);
  }
  const sql = postgres(DATABASE_URL, { max: 4 });

  // 행별 왕복은 터널 너머에서 감당이 안 된다(실측 475ms/쿼리 × 6만행 ≈ 8시간) → 다중행으로 묶는다.
  const CHUNK = Number(process.env.IMPORT_CHUNK ?? 1000);
  const chunk = <T>(arr: T[]): T[][] => {
    const out: T[][] = [];
    for (let i = 0; i < arr.length; i += CHUNK) out.push(arr.slice(i, i + CHUNK));
    return out;
  };

  // ponytail: 배치 upsert 를 live 에 커밋하기 전 한 번 돌려보는 용도. 결과 수치는 그대로 찍고 롤백한다.
  const ROLLBACK = process.env.ROLLBACK === '1';
  const ROLLBACK_SIGNAL = 'ROLLBACK_REQUESTED';
  type Summary = {
    groups: number;
    skus: number;
    inserted: number;
    alreadyOk: number;
    conflicts: { barcode: string; wantedSku: string; ownerSku: string }[];
    secondaryInserted: number;
    secondaryAlreadyOk: number;
    secondaryConflicts: Barcode2Plan['conflicts'];
    taken: TakenName[];
  };
  let captured: Summary | null = null;

  try {
    const summary = await sql
      .begin(async (txRaw) => {
        // postgres TransactionSql 는 Omit 기반이라 호출 시그니처가 사라진다(TS 한계) → 호출 가능한 Sql 로 취급.
        const tx = txRaw as unknown as Sql;
        const now = new Date();
        const { groups, skus, taken } = await dropTakenNames(tx, plan);

        // 1) sku_groups upsert (배치). 한 문장 안에 같은 code 가 두 번 들어가면 ON CONFLICT 가
        //    같은 행을 두 번 건드려 에러나므로 code 로 먼저 유일화한다.
        const uniqueGroups = [...new Map(groups.map((g) => [g.code, g])).values()];
        const groupIdByCode = new Map<string, string>();
        for (const part of chunk(uniqueGroups)) {
          const rows = part.map((g) => ({ name: g.name, code: g.code, updated_at: now }));
          // 제네릭을 붙이면 다중행 헬퍼(tx(rows, ...)) 인자 타입이 never 로 좁혀진다(postgres.js 타입 한계)
          // → 제네릭 대신 결과를 캐스팅한다.
          const res = (await tx`
          INSERT INTO sku_groups ${tx(rows, 'name', 'code', 'updated_at')}
          ON CONFLICT (code) DO UPDATE SET name = excluded.name, updated_at = ${now}
          RETURNING id, code
        `) as unknown as { id: string; code: string }[];
          for (const r of res) groupIdByCode.set(r.code, r.id);
        }

        // 2) skus upsert (배치). skus 는 itemCode 로 이미 dedup 되어 code 가 유일하다.
        const [defaultProfile] = (await tx`
        SELECT id FROM delivery_profiles WHERE 'in_house' = ANY(supported_fulfillment_modes) ORDER BY created_at LIMIT 1
      `) as unknown as { id: string }[];
        const defaultProfileId = defaultProfile?.id ?? null;
        const skuIdByCode = new Map<string, string>();
        for (const part of chunk(skus)) {
          const rows = part.map((s) => ({
            name: s.name,
            code: s.code,
            option_key: s.optionKey,
            group_id: s.groupCode ? (groupIdByCode.get(s.groupCode) ?? null) : null,
            delivery_profile_id: defaultProfileId,
            updated_at: now,
          }));
          const res = (await tx`
          INSERT INTO skus ${tx(rows, 'name', 'code', 'option_key', 'group_id', 'delivery_profile_id', 'updated_at')}
          ON CONFLICT (code) DO UPDATE SET
            name = excluded.name, option_key = excluded.option_key,
            group_id = excluded.group_id,
            delivery_profile_id = COALESCE(skus.delivery_profile_id, excluded.delivery_profile_id),
            updated_at = ${now}
          RETURNING id, code
        `) as unknown as { id: string; code: string }[];
          for (const r of res) skuIdByCode.set(r.code, r.id);
        }

        // 3) 대표 바코드. itemCode 를 바코드로 위조하지 않고, 빈 바코드는 건너뛴다.
        //    - 이미 같은 sku 에 달려있으면 그대로 둠(멱등)
        //    - 다른 sku 가 그 바코드를 점유 중이면 충돌로 보고 보고만 함(조용히 무시 X)
        //    - 새 바코드는 해당 sku 의 기존 primary 를 내리고 단일 primary 로 삽입(변경 바코드도 정리됨)
        const wanted = skus
          .map((s) => ({ skuId: skuIdByCode.get(s.code)!, barcode: s.barcode }))
          .filter((r) => r.skuId && r.barcode);

        // 기존 점유자를 배치로 미리 읽어둔다(행별 SELECT 였던 자리).
        const ownerByBarcode = new Map<string, string>();
        for (const part of chunk(wanted.map((w) => w.barcode))) {
          const res = (await tx`
          SELECT barcode, sku_id FROM sku_barcodes WHERE barcode IN ${tx(part)}
        `) as unknown as { barcode: string; sku_id: string }[];
          for (const r of res) ownerByBarcode.set(r.barcode, r.sku_id);
        }

        let alreadyOk = 0;
        const conflicts: { barcode: string; wantedSku: string; ownerSku: string }[] = [];
        const toInsert: { skuId: string; barcode: string }[] = [];
        for (const w of wanted) {
          const owner = ownerByBarcode.get(w.barcode);
          if (owner) {
            if (owner === w.skuId) alreadyOk++;
            else conflicts.push({ barcode: w.barcode, wantedSku: w.skuId, ownerSku: owner });
            continue;
          }
          // 같은 바코드를 두 sku 가 원하면 행별 실행 때와 같이 먼저 온 쪽이 점유하고 뒤는 충돌로 남는다.
          ownerByBarcode.set(w.barcode, w.skuId);
          toInsert.push(w);
        }

        // sku 당 primary 하나 보장: 새 바코드가 붙을 sku 들의 기존 primary 를 먼저 내린다.
        for (const part of chunk(toInsert.map((w) => w.skuId))) {
          await tx`UPDATE sku_barcodes SET is_primary = false, updated_at = ${now}
                 WHERE sku_id IN ${tx(part)} AND is_primary = true`;
        }
        for (const part of chunk(toInsert)) {
          const rows = part.map((w) => ({ sku_id: w.skuId, barcode: w.barcode, is_primary: true, updated_at: now }));
          await tx`INSERT INTO sku_barcodes ${tx(rows, 'sku_id', 'barcode', 'is_primary', 'updated_at')}`;
        }

        // 4) 보조 바코드(바코드번호2, #1356). 대표 배정이 끝난 ownerByBarcode 를 그대로 점유 상태로 쓴다 —
        //    이번 실행에서 대표로 선점한 값도 들어 있어 «대표가 먼저 차지한다» 가 지켜진다. 대표는 건드리지 않는다.
        const secondaryWants: Barcode2Want[] = skus
          .filter((s) => skuIdByCode.has(s.code))
          .map((s) => ({ skuId: skuIdByCode.get(s.code)!, primary: s.barcode, secondary: s.barcode2 }));
        const unknownSecondaries = [
          ...new Set(secondaryWants.map((w) => w.secondary).filter((b) => b && !ownerByBarcode.has(b))),
        ];
        for (const part of chunk(unknownSecondaries)) {
          const res = (await tx`
          SELECT barcode, sku_id FROM sku_barcodes WHERE barcode IN ${tx(part)}
        `) as unknown as { barcode: string; sku_id: string }[];
          for (const r of res) ownerByBarcode.set(r.barcode, r.sku_id);
        }
        const secondary = planSecondaryBarcodes(secondaryWants, ownerByBarcode);
        for (const part of chunk(secondary.insert)) {
          const rows = part.map((w) => ({ sku_id: w.skuId, barcode: w.barcode, is_primary: false, updated_at: now }));
          await tx`INSERT INTO sku_barcodes ${tx(rows, 'sku_id', 'barcode', 'is_primary', 'updated_at')}
                 ON CONFLICT (barcode) DO NOTHING`;
        }

        captured = {
          groups: groupIdByCode.size,
          skus: skuIdByCode.size,
          inserted: toInsert.length,
          alreadyOk,
          conflicts,
          secondaryInserted: secondary.insert.length,
          secondaryAlreadyOk: secondary.alreadyOk,
          secondaryConflicts: secondary.conflicts,
          taken,
        };
        if (ROLLBACK) throw new Error(ROLLBACK_SIGNAL);
        return captured;
      })
      .catch((e: unknown) => {
        if (e instanceof Error && e.message === ROLLBACK_SIGNAL && captured) return captured;
        throw e;
      });

    console.log(`✔ sku_groups: ${summary.groups}개 upsert`);
    if (ROLLBACK) console.log('↩️  ROLLBACK=1 — 아래 수치는 롤백된 결과다(DB 미반영).');
    console.log(`✔ skus: ${summary.skus}개 upsert`);
    if (summary.taken.length) {
      console.warn(`\n⚠️  이미 있는 이름 ${summary.taken.length}건(다른 SKU 가 쓰는 중 — 가져오지 않음):`);

      for (const t of summary.taken) {
        console.warn(`   code=${t.code} name="${t.name}" 이미 쓰는 sku=${t.ownerCode}`);
      }

      console.warn(
        '   → 이름을 바꾸거나 이미 있는 SKU 를 정리한 뒤 재실행하세요. 새 품목이면 그 전에는 sync-stock 이 없는 품목이라고 멈춘다.',
      );
    }
    console.log(`✔ sku_barcodes: 신규 ${summary.inserted}개 / 기존 유지 ${summary.alreadyOk}개`);
    if (summary.conflicts.length) {
      console.warn(`\n⚠️  바코드 충돌 ${summary.conflicts.length}건(다른 SKU 가 이미 점유 — 미반영):`);
      for (const c of summary.conflicts.slice(0, 20)) {
        console.warn(`   barcode=${c.barcode} 원하던 sku=${c.wantedSku} 점유 sku=${c.ownerSku}`);
      }
      console.warn('   → 의도된 이전이면 수동 정리 후 재실행하세요.');
    }
    console.log(
      `✔ sku_barcodes 보조(바코드번호2): 신규 ${summary.secondaryInserted}개 / 기존 유지 ${summary.secondaryAlreadyOk}개`,
    );
    if (summary.secondaryConflicts.length) {
      console.warn(`\n⚠️  보조 바코드 충돌 ${summary.secondaryConflicts.length}건(다른 SKU 가 이미 점유 — 미반영):`);
      for (const c of summary.secondaryConflicts.slice(0, 20)) {
        console.warn(`   barcode=${c.barcode} 원하던 sku=${c.skuId} 점유 sku=${c.ownerSkuId}`);
      }
    }
    console.log('\n✅ 임포트 완료.');
  } finally {
    await sql.end();
  }
}

// 테스트에서 import 할 때는 main 을 자동 실행하지 않는다.
if (require.main === module) {
  main().catch((err: unknown) => {
    console.error('\n❌ 실패:', err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
