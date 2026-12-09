#!/usr/bin/env ts-node

/**
 * 검색 결과 전후 비교.
 *
 *   npm run search:eval -- --base-url=http://localhost:3060 --out=apps/search/eval-out/after.json
 *   npm run search:eval -- --compare apps/search/eval-out/before.json apps/search/eval-out/after.json
 *
 * 조회는 track=false 로 보내 검색 통계에 남기지 않는다. 판정 사례는 test/eval-keywords.json.
 */

import * as fs from 'fs';
import * as path from 'path';
import { checkCase, compareSnapshots, EvalCase, EvalRow } from './eval-search.lib';

const KEYWORDS_FILE = path.resolve(__dirname, '../test/eval-keywords.json');
const PAGE_SIZE = 100;
const MAX_PAGES = 5;

type KeywordsFile = { regression: string[]; target: { q: string }[]; cases?: EvalCase[] };
type ApiItem = { productId: string; name: string };
type ApiResponse = {
  items: ApiItem[];
  pagination: { total: number };
  correctedQuery?: string;
  resolution?: string;
  keywordMatchCount?: number;
  similarItems?: ApiItem[];
};

function loadKeywords(): KeywordsFile {
  return JSON.parse(fs.readFileSync(KEYWORDS_FILE, 'utf8')) as KeywordsFile;
}

async function fetchPage(baseUrl: string, q: string, page: number): Promise<ApiResponse> {
  const params = new URLSearchParams({ q, size: String(PAGE_SIZE), page: String(page), track: 'false' });
  const response = await fetch(`${baseUrl}/search/products?${params.toString()}`);
  if (!response.ok) {
    throw new Error(`"${q}" p${page}: HTTP ${response.status}`);
  }
  return (await response.json()) as ApiResponse;
}

async function snapshotOne(baseUrl: string, q: string): Promise<EvalRow> {
  const startedAt = Date.now();
  const first = await fetchPage(baseUrl, q, 1);
  const tookMs = Date.now() - startedAt;

  const items = [...first.items];
  for (let page = 2; page <= MAX_PAGES && items.length < first.pagination.total; page++) {
    const next = await fetchPage(baseUrl, q, page);
    if (next.items.length === 0) break;
    items.push(...next.items);
  }

  return {
    q,
    total: first.pagination.total,
    keywordMatchCount: first.keywordMatchCount ?? null,
    correctedQuery: first.correctedQuery ?? null,
    resolution: first.resolution ?? null,
    mainIds: items.map((item) => item.productId),
    mainNames: items.map((item) => item.name),
    similarIds: (first.similarItems ?? []).map((item) => item.productId),
    similarNames: (first.similarItems ?? []).map((item) => item.name),
    tookMs,
  };
}

async function runSnapshot(baseUrl: string, outFile: string): Promise<void> {
  const keywords = loadKeywords();
  const queries = [
    ...new Set([...keywords.regression, ...keywords.target.map((t) => t.q), ...(keywords.cases ?? []).map((c) => c.q)]),
  ];

  const rows: EvalRow[] = [];
  for (const q of queries) {
    rows.push(await snapshotOne(baseUrl, q));
    process.stdout.write(`\r${rows.length}/${queries.length}`);
  }
  process.stdout.write('\n');

  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  fs.writeFileSync(outFile, JSON.stringify(rows, null, 1));
  console.log(`saved ${rows.length} rows → ${outFile}`);
}

function runCompare(beforeFile: string, afterFile: string): number {
  const before = JSON.parse(fs.readFileSync(beforeFile, 'utf8')) as EvalRow[];
  const after = JSON.parse(fs.readFileSync(afterFile, 'utf8')) as EvalRow[];
  const result = compareSnapshots(before, after);
  const afterByQ = new Map(after.map((row) => [row.q, row]));

  console.log('\n## 건수 (전 → 후)');
  for (const t of result.totals) {
    if (t.before !== t.after) console.log(`  ${t.q}: ${t.before} → ${t.after}`);
  }

  console.log(`\n## 이름에 검색어가 든 상품이 본 목록에서 빠짐: ${result.lostExact.length}`);
  for (const lost of result.lostExact) console.log(`  [${lost.q}] ${lost.name} (${lost.id})`);

  console.log(`\n## 결과가 있다가 0건이 된 검색어: ${result.becameZero.length}`);
  for (const q of result.becameZero) console.log(`  ${q}`);

  console.log(`\n## 느려진 검색어: ${result.slower.length}`);
  for (const s of result.slower) console.log(`  ${s.q}: ${s.beforeMs}ms → ${s.afterMs}ms`);

  let failedCases = 0;
  console.log('\n## 판정 사례');
  for (const c of loadKeywords().cases ?? []) {
    const row = afterByQ.get(c.q);
    if (!row) {
      failedCases += 1;
      console.log(`  ✗ ${c.q}: 스냅샷에 없음`);
      continue;
    }
    const verdict = checkCase(c, row);
    if (!verdict.ok) failedCases += 1;
    console.log(
      `  ${verdict.ok ? '✓' : '✗'} ${c.q} (${row.total}건)${verdict.ok ? '' : ` — ${verdict.reasons.join('; ')}`}`,
    );
  }

  return result.lostExact.length > 0 || failedCases > 0 ? 1 : 0;
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const option = (name: string): string | undefined => {
    const found = args.find((arg) => arg.startsWith(`${name}=`));
    return found ? found.slice(name.length + 1) : undefined;
  };

  if (args.includes('--compare')) {
    const files = args.filter((arg) => !arg.startsWith('--'));
    if (files.length !== 2) throw new Error('--compare <before.json> <after.json>');
    process.exit(runCompare(files[0], files[1]));
  }

  const baseUrl = option('--base-url');
  const outFile = option('--out');
  if (!baseUrl || !outFile) {
    throw new Error('--base-url=<url> --out=<file.json> 이 필요합니다 (또는 --compare <before> <after>)');
  }
  await runSnapshot(baseUrl.replace(/\/$/, ''), path.resolve(outFile));
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
