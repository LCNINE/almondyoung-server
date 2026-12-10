export type AddonEditInput = {
  canEdit: boolean;
  initialized: boolean;
  loadFailed: boolean;
  pending: boolean;
  saving: boolean;
  dirty: boolean;
};

export type AddonEditState = {
  canAdd: boolean;
  canSave: boolean;
  canReorder: boolean;
};

export function addonEditState(input: AddonEditInput): AddonEditState {
  const ready = input.canEdit && input.initialized && !input.pending && !input.loadFailed;

  return {
    canAdd: ready && !input.saving,
    canSave: ready && !input.saving && input.dirty,
    canReorder: ready && !input.saving,
  };
}

export function resolveAddonVersionId(
  versionId: string | null,
  activeVersionId: string | null | undefined
): string | null {
  return versionId ?? activeVersionId ?? null;
}
