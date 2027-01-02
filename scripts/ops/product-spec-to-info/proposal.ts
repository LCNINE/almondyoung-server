import { extractSpecSection } from './spec-section';

export type Proposal = {
  masterId: string;
  name: string;
  expectedActiveVersionId: string;
  description: string;
  brand?: string;
  productInfo: Record<string, string>;
  filledKeys: string[];
};

export type ActiveRow = {
  master_id: string;
  version_id: string;
  name: string;
  description: string;
  brand: string | null;
  product_info: Record<string, string> | null;
};

function isEmpty(value: string | null | undefined): boolean {
  return (value ?? '').trim().length === 0;
}

// 이미 값이 있는 칸은 덮어쓰지 않는다. 옮길 값이 하나도 없어도 본문 표는 지운다
export function toProposal(row: ActiveRow): Proposal | { masterId: string; skip: string } {
  const extraction = extractSpecSection(row.description);

  if (extraction.kind === 'none') return { masterId: row.master_id, skip: '스펙 섹션을 못 찾음' };

  if (extraction.kind === 'skip') return { masterId: row.master_id, skip: extraction.reason };

  const existing = row.product_info ?? {};
  const filledKeys: string[] = [];
  const productInfo: Record<string, string> = { ...existing };

  for (const [key, value] of Object.entries(extraction.productInfo)) {
    if (!value || !isEmpty(existing[key])) continue;

    productInfo[key] = value;
    filledKeys.push(key);
  }

  const brand = extraction.brand && isEmpty(row.brand) ? extraction.brand.slice(0, 100) : undefined;

  if (brand) filledKeys.unshift('brand');

  return {
    masterId: row.master_id,
    name: row.name,
    expectedActiveVersionId: row.version_id,
    description: extraction.stripped,
    ...(brand ? { brand } : {}),
    productInfo,
    filledKeys,
  };
}
