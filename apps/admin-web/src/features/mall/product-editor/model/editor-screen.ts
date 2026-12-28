import type { MasterVersionDto } from '@/lib/types/dto/products';

export type EditorTarget = {
  target: MasterVersionDto;
  active: MasterVersionDto | null;
  drafts: MasterVersionDto[];
};

function flatten(versions: MasterVersionDto[]): MasterVersionDto[] {
  return versions.flatMap((version) => [
    version,
    ...flatten(version.children ?? []),
  ]);
}

export function findActiveId(versions: MasterVersionDto[]): string | null {
  return (
    flatten(versions).find((version) => version.status === 'active')?.id ?? null
  );
}

export function chooseVersion(
  versions: MasterVersionDto[],
  versionId: string | null
): EditorTarget | null {
  const all = flatten(versions);
  const activeId = findActiveId(versions);
  const active = all.find((version) => version.id === activeId) ?? null;
  const target = all.find((version) => version.id === (versionId ?? activeId));

  if (!target || target.status === 'inactive') {
    return null;
  }

  const drafts = all
    .filter((version) => version.status === 'draft')
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));

  return { target, active, drafts };
}

export function findNewDraft(
  versions: MasterVersionDto[],
  {
    knownIds,
    userId,
    parentId,
  }: { knownIds: string[]; userId: string; parentId: string }
): string | null {
  const created = flatten(versions).filter(
    (version) =>
      version.status === 'draft' &&
      version.draftOwnerId === userId &&
      version.parentVersionId === parentId &&
      !knownIds.includes(version.id)
  );

  return created.length === 1 ? created[0].id : null;
}

export function findOwnerId(
  versions: MasterVersionDto[],
  versionId: string
): string | null {
  return (
    flatten(versions).find((version) => version.id === versionId)
      ?.draftOwnerId ?? null
  );
}

export function isOthersDraft(
  version: Pick<MasterVersionDto, 'status' | 'draftOwnerId'>,
  userId: string | undefined
): boolean {
  return (
    version.status === 'draft' &&
    Boolean(version.draftOwnerId) &&
    version.draftOwnerId !== userId
  );
}
