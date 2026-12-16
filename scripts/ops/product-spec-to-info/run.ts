import { appendFile, readFile, writeFile } from 'node:fs/promises';
import postgres, { Sql } from 'postgres';
import { createServiceConnection } from '../../seeding/lib/db-connection';
import { resolveRegistry, sstShellStage } from '../../seeding/lib/tenant-registry';
import { type ActiveRow, type Proposal, toProposal } from './proposal';

const PACE_MS = 5000;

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
    .map((svc) => ({ label: svc.database, sql: createServiceConnection(svc.database, { max: 1, connect_timeout: 30 }) }));
}

async function loadActiveWithSpec(sql: Sql): Promise<ActiveRow[]> {
  return sql<ActiveRow[]>`
    SELECT v.master_id, v.id AS version_id, v.name, v.description, v.brand, v.product_info
    FROM product_master_versions v
    JOIN product_masters m ON m.id = v.master_id
    WHERE v.status = 'active'
      AND m.deleted_at IS NULL
      AND v.description ~ '(^|\n)##\s*상세\s*스펙'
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

  console.log(`[${label}] 스펙 섹션이 있는 상품 ${results.length}건 → 정리 대상 ${proposals.length}건, 건너뜀 ${skips.length}건`);
  console.log(`[${label}] 칸별로 새로 채워지는 건수: ${JSON.stringify(Object.fromEntries(byKey))}`);

  const reasons = new Map<string, number>();
  for (const skip of skips) reasons.set(skip.skip, (reasons.get(skip.skip) ?? 0) + 1);
  for (const [reason, count] of reasons) console.log(`[${label}] 건너뜀 ${count}건: ${reason}`);

  for (const proposal of proposals.slice(0, 5)) {
    console.log(`\n--- ${proposal.name} (${proposal.masterId})`);
    console.log(`채움: ${proposal.filledKeys.join(', ') || '없음'}${proposal.brand ? ` / 브랜드 ${proposal.brand}` : ''}`);
    console.log(`상품정보: ${JSON.stringify(proposal.productInfo)}`);
  }

  return proposals;
}

async function request<T>(method: string, url: string, body?: unknown): Promise<T> {
  const token = process.env.CORE_ADMIN_TOKEN;

  if (!token) throw new Error('--apply 는 CORE_ADMIN_TOKEN 이 필요하다');

  const response = await fetch(url, {
    method,
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const json = (await response.json().catch(() => ({}))) as { data?: T } & T;

  if (!response.ok) throw new Error(`${method} ${url} → ${response.status} ${JSON.stringify(json).slice(0, 300)}`);

  return json.data ?? json;
}

// 상품마다 초안 → 수정 → 기대 버전 확인 발행. 실패하면 그 상품에서 멈추고 재시도하지 않는다
async function apply(proposals: Proposal[], journalPath: string): Promise<void> {
  const base = process.env.CORE_API_BASE;

  if (!base) throw new Error('--apply 는 CORE_API_BASE 가 필요하다 (예: https://core.example/api)');

  const done = new Set(
    (await readFile(journalPath, 'utf8').catch(() => ''))
      .split('\n')
      .filter(Boolean)
      .map((line) => (JSON.parse(line) as { masterId: string }).masterId),
  );

  for (const proposal of proposals) {
    if (done.has(proposal.masterId)) continue;

    const masters = `${base}/masters/${proposal.masterId}`;
    const current = await request<{ id: string; status: string }>('GET', masters);

    if (current.id !== proposal.expectedActiveVersionId) {
      console.log(`건너뜀(그사이 수정됨): ${proposal.name}`);
      continue;
    }

    const draft = await request<{ id: string; status: string }>('POST', `${masters}/versions`, {
      parentVersionId: proposal.expectedActiveVersionId,
      copyMappings: true,
    });

    if (draft.status !== 'draft') throw new Error(`초안이 아니다: ${draft.id}`);

    await request('PUT', `${masters}/versions/${draft.id}`, {
      description: proposal.description,
      productInfo: proposal.productInfo,
      ...(proposal.brand ? { brand: proposal.brand } : {}),
    });
    await request('PATCH', `${masters}/versions/${draft.id}/publish`, {
      origin: 'bulk_import',
      expectedActiveVersionId: proposal.expectedActiveVersionId,
    });
    await appendFile(journalPath, `${JSON.stringify({ masterId: proposal.masterId, versionId: draft.id })}\n`);
    console.log(`완료: ${proposal.name}`);

    await new Promise((resolve) => setTimeout(resolve, PACE_MS));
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

      if (args.includes('--apply')) await apply(proposals, `${out}/${label}-journal.ndjson`);
    } finally {
      await sql.end({ timeout: 5 });
    }
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : 'failed');
  process.exitCode = 1;
});
