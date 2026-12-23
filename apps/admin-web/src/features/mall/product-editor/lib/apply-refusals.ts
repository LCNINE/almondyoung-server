import { products } from '@/lib/api/domains';
import { parseServerError, record } from '@/lib/api/server-error';
import type { VersionLifecycleError } from '../../products-detail/components/version-lifecycle-actions/version-lifecycle-actions-model';
import type { EditorRow } from '../model/editor-row';
import { findActiveId } from '../model/editor-screen';
import type { StoredLinks } from './save-plan';

export const CONFLICT_TITLE = '다른 사람이 먼저 반영했어요';
export const CONFLICT_TEXT =
  '그 내용을 덮어쓰지 않으려고 반영하지 않았어요. 고친 내용은 드래프트에 남아 있어요.';

export async function readStartConflict(
  masterId: string,
  error: unknown
): Promise<VersionLifecycleError | null> {
  if (!parseServerError(error).conflict) {
    return null;
  }

  try {
    const activeId = findActiveId(
      await products.versions.listByMaster(masterId)
    );

    return activeId
      ? { title: CONFLICT_TITLE, details: [CONFLICT_TEXT] }
      : null;
  } catch {
    return null;
  }
}

const NAMING_CODES = ['HELD_STOCK_CHANGED', 'HELD_STOCK_NOT_APPLIED'];

export function readNamedOptions(
  error: unknown,
  rows: Pick<EditorRow, 'variantId' | 'label'>[]
): string[] | null {
  const { code, errors } = parseServerError(error);

  if (!code || !NAMING_CODES.includes(code)) {
    return null;
  }

  const ids = new Set(
    (Array.isArray(errors) ? errors : []).flatMap((entry) => {
      const variantId = record(entry)?.variantId;

      return typeof variantId === 'string' ? [variantId] : [];
    })
  );

  return rows
    .filter((row) => row.variantId && ids.has(row.variantId))
    .map((row) => row.label || '이 상품');
}

function toStoredLink(value: unknown): StoredLinks['links'] {
  const link = record(value);

  if (typeof link?.skuId !== 'string' || typeof link.quantity !== 'number') {
    return [];
  }

  return [
    {
      skuId: link.skuId,
      quantity: link.quantity,
      ...(typeof link.skuName === 'string' && { skuName: link.skuName }),
      ...(typeof link.skuCode === 'string' && { skuCode: link.skuCode }),
    },
  ];
}

export function readLinkConflicts(error: unknown): StoredLinks[] {
  const { code, errors } = parseServerError(error);

  if (code !== 'VARIANT_LINKS_CHANGED' || !Array.isArray(errors)) {
    return [];
  }

  return errors.flatMap((entry): StoredLinks[] => {
    const conflict = record(entry);

    return typeof conflict?.variantId === 'string' &&
      Array.isArray(conflict.links)
      ? [
          {
            variantId: conflict.variantId,
            links: conflict.links.flatMap(toStoredLink),
          },
        ]
      : [];
  });
}
