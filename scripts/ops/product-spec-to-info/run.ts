import { appendFile, readFile, writeFile } from 'node:fs/promises';
import postgres, { Sql } from 'postgres';
import { createServiceConnection } from '../../seeding/lib/db-connection';
import { resolveRegistry, sstShellStage } from '../../seeding/lib/tenant-registry';
import { Workbook } from 'exceljs';
import { type ActiveRow, type Proposal, toProposal } from './proposal';
import { ALLOWED_CHANGE_LABELS, editProductSheet } from './workbook-edit';

function argValue(args: string[], name: string): string | undefined {
  const i = args.indexOf(name);

  if (i < 0) return undefined;

  const value = args[i + 1];

  if (value === undefined || value.startsWith('--')) throw new Error(`${name} 에 값이 없다`);

  return value;
}

// local 은 DATABASE_URL, 그 밖의 stage 는 sst shell 의 테넌트 core DB 로 붙는다
function openConnections(stage: string, tenant: string | undefined): { label: string; sql: Sql }[] {
  if (stage === 'local') {
    const url = process.env.DATABASE_URL;

    if (!url) throw new Error('local 은 DATABASE_URL 이 필요하다 (dotenv -e apps/core/.env -- ...)');

    return [{ label: 'local', sql: postgres(url, { max: 1, connect_timeout: 10 }) }];
  }

  const shellStage = sstShellStage(process.env);

  if (shellStage !== stage) {
    throw new Error(`--stage ${stage} 가 sst shell 의 stage(${shellStage ?? '없음'})와 다르다`);
  }

  return resolveRegistry({ deployment: 'lcnine-services', tenant })
    .filter((svc) => svc.name === 'core')
    .map((svc) => ({
      label: svc.database,
      sql: createServiceConnection(svc.database, { max: 1, connect_timeout: 30 }),
    }));
}

async function loadActiveWithSpec(sql: Sql): Promise<ActiveRow[]> {
  return sql<ActiveRow[]>`
    SELECT v.master_id, v.id AS version_id, v.name, v.description, v.brand, v.product_info
    FROM product_master_versions v
    JOIN product_masters m ON m.id = v.master_id
    WHERE v.status = 'active'
      AND m.deleted_at IS NULL
      AND v.description ~ '(^|\\n)##\\s*상세\\s*스펙'
    ORDER BY v.master_id
  `;
}

function report(label: string, results: ReturnType<typeof toProposal>[]): Proposal[] {
  const proposals = results.filter((r): r is Proposal => !('skip' in r));
  const skips = results.filter((r): r is { masterId: string; skip: string } => 'skip' in r);
  const byKey = new Map<string, number>();

  for (const proposal of proposals) {
    for (const key of proposal.filledKeys) byKey.set(key, (byKey.get(key) ?? 0) + 1);
  }

  console.log(
    `[${label}] 스펙 섹션이 있는 상품 ${results.length}건 → 정리 대상 ${proposals.length}건, 건너뜀 ${skips.length}건`,
  );
  console.log(`[${label}] 칸별로 새로 채워지는 건수: ${JSON.stringify(Object.fromEntries(byKey))}`);

  const reasons = new Map<string, number>();
  for (const skip of skips) reasons.set(skip.skip, (reasons.get(skip.skip) ?? 0) + 1);
  for (const [reason, count] of reasons) console.log(`[${label}] 건너뜀 ${count}건: ${reason}`);

  for (const proposal of proposals.slice(0, 5)) {
    console.log(`\n--- ${proposal.name} (${proposal.masterId})`);
    console.log(
      `채움: ${proposal.filledKeys.join(', ') || '없음'}${proposal.brand ? ` / 브랜드 ${proposal.brand}` : ''}`,
    );
    console.log(`상품정보: ${JSON.stringify(proposal.productInfo)}`);
  }

  return proposals;
}

const POLL_MS = 5000;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  const base = process.env.CORE_API_BASE;
  const token = process.env.CORE_ADMIN_TOKEN;

  if (!base || !token) throw new Error('--apply 는 CORE_API_BASE·CORE_ADMIN_TOKEN 이 필요하다');

  const isForm = body instanceof FormData;
  const response = await fetch(`${base}${path}`, {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      ...(isForm || body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    body: body === undefined ? undefined : isForm ? body : JSON.stringify(body),
  });
  const json = (await response.json().catch(() => ({}))) as { data?: T } & T;

  if (!response.ok) throw new Error(`${method} ${path} → ${response.status} ${JSON.stringify(json).slice(0, 300)}`);

  return json.data !== undefined && !Array.isArray(json.data) ? json.data : json;
}

type Progress = { phase: string; phaseError: string | null; publishCounts: { status: string; count: number }[] };
type Item = {
  id: string;
  rowKey: string;
  productName: string;
  status: string;
  errorMessage: string | null;
  changes: { label: string }[];
  conflicts: { field: string }[];
};

async function waitPhase(sessionId: string, done: string[]): Promise<Progress> {
  for (;;) {
    const progress = await request<Progress>('GET', `/product-bulk-sessions/${sessionId}`);

    if (done.includes(progress.phase)) return progress;

    if (progress.phase === 'failed' || progress.phase === 'canceled') {
      throw new Error(`세션 ${sessionId} 가 ${progress.phase}: ${progress.phaseError ?? ''}`);
    }

    await sleep(POLL_MS);
  }
}

async function listItems(sessionId: string): Promise<Item[]> {
  const items: Item[] = [];

  for (let page = 1; ; page++) {
    const result = await request<{ data: Item[]; total: number }>(
      'GET',
      `/product-bulk-sessions/${sessionId}/items?page=${page}&limit=100`,
    );
    items.push(...result.data);

    if (result.data.length === 0 || items.length >= result.total) return items;
  }
}

async function downloadForm(masterIds: string[]) {
  const { exportId } = await request<{ exportId: string }>('POST', '/product-forms', { masterIds });

  for (;;) {
    const status = await request<{ status: string; errorMessage: string | null }>('GET', `/product-forms/${exportId}`);

    if (status.status === 'completed') break;

    if (status.status === 'failed') throw new Error(`양식 내려받기 실패: ${status.errorMessage ?? ''}`);

    await sleep(POLL_MS);
  }

  const { url } = await request<{ url: string }>('GET', `/product-forms/${exportId}/download-url`);
  const file = await fetch(url);

  if (!file.ok) throw new Error(`양식 파일 받기 실패 ${file.status}`);

  return file.arrayBuffer();
}

// 상품 일괄 수정 세션 하나: 내려받기 → 칸 채우기 → 올리기 → 검토 확인 → 승인 → 발행 완료까지
async function applyChunk(masterIds: string[], name: string): Promise<string | null> {
  const workbook = new Workbook();
  await workbook.xlsx.load(await downloadForm(masterIds));

  const edit = editProductSheet(workbook);
  for (const [reason, count] of edit.skipped) console.log(`  건너뜀 ${count}건: ${reason}`);

  if (edit.edited === 0) return null;

  const form = new FormData();
  form.append('name', name);
  form.append('file', new Blob([await workbook.xlsx.writeBuffer()]), `${name}.xlsx`);
  const { sessionId } = await request<{ sessionId: string }>('POST', '/product-bulk-sessions', form);

  await waitPhase(sessionId, ['review']);

  const items = await listItems(sessionId);
  const foreign = items.flatMap((item) =>
    item.changes.filter((c) => !ALLOWED_CHANGE_LABELS.has(c.label)).map((c) => `${item.productName}: ${c.label}`),
  );

  if (foreign.length > 0) {
    await request('POST', `/product-bulk-sessions/${sessionId}/cancel`);
    throw new Error(`상세설명·브랜드·상품정보 밖의 칸이 바뀌어 세션을 취소했다:\n${foreign.slice(0, 10).join('\n')}`);
  }

  // 그사이 MD 가 고친 칸은 MD 값을 지킨다
  for (const item of items.filter((i) => i.conflicts.length > 0)) {
    const decisions = Object.fromEntries(item.conflicts.map((c) => [c.field, 'skip']));
    await request('PATCH', `/product-bulk-sessions/${sessionId}/items/${item.id}/conflict-decision`, { decisions });
  }

  for (const item of items.filter((i) => i.status === 'invalid')) {
    console.log(`  검증 실패로 빠짐: ${item.productName} — ${item.errorMessage ?? ''}`);
  }

  if (!items.some((i) => i.status === 'pending')) return sessionId;

  await request('POST', `/product-bulk-sessions/${sessionId}/approve`);
  await waitPhase(sessionId, ['drafted']);
  await request('POST', `/product-bulk-sessions/${sessionId}/publish`);

  const published = await waitPhase(sessionId, ['published']);
  console.log(`  발행 결과: ${JSON.stringify(published.publishCounts)}`);

  return sessionId;
}

// 세션 하나씩 차례로. 발행이 끝난 뒤에도 Medusa 동기화가 따라오도록 다음 세션 전에 쉰다
async function apply(masterIds: string[], journalPath: string, chunkSize: number, pauseSeconds: number): Promise<void> {
  const done = new Set(
    (await readFile(journalPath, 'utf8').catch(() => ''))
      .split('\n')
      .filter(Boolean)
      .flatMap((line) => (JSON.parse(line) as { masterIds: string[] }).masterIds),
  );
  const pending = masterIds.filter((id) => !done.has(id));

  for (let i = 0; i < pending.length; i += chunkSize) {
    const chunk = pending.slice(i, i + chunkSize);
    const name = `상세 스펙 표 → 상품정보 ${i / chunkSize + 1}`;
    console.log(`\n${name} (${chunk.length}건, 남은 ${pending.length - i}건)`);

    const sessionId = await applyChunk(chunk, name);
    await appendFile(journalPath, `${JSON.stringify({ sessionId, masterIds: chunk })}\n`);

    if (i + chunkSize < pending.length) await sleep(pauseSeconds * 1000);
  }
}

async function main() {
  const args = process.argv.slice(2);
  const stage = argValue(args, '--stage');
  const out = argValue(args, '--out');
  const limit = Number(argValue(args, '--limit') ?? Infinity);

  if (!stage || !out) throw new Error('--stage <stage> --out <폴더> 가 필요하다');

  for (const { label, sql } of openConnections(stage, argValue(args, '--tenant'))) {
    try {
      const proposals = report(label, (await loadActiveWithSpec(sql)).map(toProposal)).slice(0, limit);
      const file = `${out}/${label}-proposals.json`;

      await writeFile(file, JSON.stringify(proposals, null, 2));
      console.log(`\n[${label}] 제안 ${proposals.length}건을 ${file} 에 썼다`);

      if (args.includes('--apply')) {
        await apply(
          proposals.map((p) => p.masterId),
          `${out}/${label}-journal.ndjson`,
          Number(argValue(args, '--chunk') ?? 100),
          Number(argValue(args, '--pause') ?? 120),
        );
      }
    } finally {
      await sql.end({ timeout: 5 });
    }
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : 'failed');
  process.exitCode = 1;
});
