import type { MasterVersionDto } from '@/lib/types/dto/products';

function flatten(versions: MasterVersionDto[]): MasterVersionDto[] {
  return versions.flatMap((version) => [
    version,
    ...flatten(version.children ?? []),
  ]);
}

export function usesEditorScreen(
  versions: MasterVersionDto[],
  versionId: string
): boolean {
  const all = flatten(versions);

  return (
    all.some(
      (version) => version.id === versionId && version.status === 'draft'
    ) && !all.some((version) => version.status === 'active')
  );
}
