import { addonEditState } from './addons-model';

const base = {
  canEdit: true,
  initialized: true,
  loadFailed: false,
  pending: false,
  saving: false,
  dirty: true,
};

describe('addonEditState', () => {
  it('allows everything once loaded and idle', () => {
    expect(addonEditState(base)).toEqual({
      canAdd: true,
      canSave: true,
      canReorder: true,
    });
  });

  it('blocks add, save and reorder before the first load finishes', () => {
    expect(addonEditState({ ...base, initialized: false })).toEqual({
      canAdd: false,
      canSave: false,
      canReorder: false,
    });
  });

  it('blocks everything while the current version query is pending', () => {
    const state = addonEditState({ ...base, pending: true });

    expect(state.canAdd || state.canSave || state.canReorder).toBe(false);
  });

  it('blocks everything when the load failed', () => {
    const state = addonEditState({ ...base, loadFailed: true });

    expect(state.canAdd || state.canSave || state.canReorder).toBe(false);
  });

  it('blocks add, save and reorder while saving', () => {
    expect(addonEditState({ ...base, saving: true })).toEqual({
      canAdd: false,
      canSave: false,
      canReorder: false,
    });
  });

  it('disables save when nothing changed', () => {
    expect(addonEditState({ ...base, dirty: false }).canSave).toBe(false);
  });

  it('blocks everything on a non-draft version', () => {
    const state = addonEditState({ ...base, canEdit: false });

    expect(state.canAdd || state.canSave || state.canReorder).toBe(false);
  });
});
