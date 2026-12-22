/** @jest-environment jsdom */

import { act, renderHook } from '@testing-library/react';
import { useEditorDraft } from './use-editor-draft';
import { useEditorSave } from './use-editor-save';
import { loadedFixture, versionFixture } from './version.fixture';

const mockUpdateVersion = jest.fn<Promise<unknown>, [unknown]>();

jest.mock('@/lib/api/domains', () => ({
  products: {
    versions: { getById: jest.fn() },
    pricing: { versions: { getRules: jest.fn() } },
  },
}));
jest.mock('@/hooks/use-permission', () => ({
  useCanRun: () => ({ status: 'ready', allowed: true }),
}));
jest.mock('@/lib/services/products/mutations', () => ({
  useUpdateMasterVersion: () => ({ mutateAsync: mockUpdateVersion }),
  useBulkUpdateDraftVariants: () => ({ mutateAsync: jest.fn() }),
  useReplaceVersionPricingRules: () => ({ mutateAsync: jest.fn() }),
}));
jest.mock('@/lib/services/matching/mutations', () => ({
  useBulkUpsertVariantMatching: () => ({ mutateAsync: jest.fn() }),
}));

const loaded = loadedFixture();

function setup() {
  return renderHook(() => {
    const draft = useEditorDraft(loaded);
    const save = useEditorSave({
      masterId: 'm-1',
      versionId: 'ver-1',
      loaded,
      getForm: draft.getForm,
      updateForm: draft.updateForm,
      markGone: draft.markGone,
    });

    return { ...draft, ...save };
  });
}

it('저장하는 동안 고친 것은 남고, 이어서 저장한다', async () => {
  let finish: () => void = () => undefined;
  mockUpdateVersion.mockReturnValueOnce(
    new Promise((resolve) => {
      finish = () => resolve(versionFixture({ name: '첫 이름' }));
    })
  );
  mockUpdateVersion.mockResolvedValueOnce(
    versionFixture({ name: '둘째 이름' })
  );
  const { result } = setup();

  function edit(name: string, photos: string[]) {
    act(() => {
      result.current.update((draft) => ({
        ...draft,
        photos,
        info: { ...draft.info, name },
      }));
      result.current.schedule();
    });
  }

  edit('첫 이름', ['p1', 'p2', 'p3']);
  let flushed: Promise<void> = Promise.resolve();
  await act(async () => {
    flushed = result.current.flush();
    await Promise.resolve();
  });
  edit('둘째 이름', ['p2', 'p1', 'p3']);

  await act(async () => {
    finish();
    await flushed;
  });

  expect(mockUpdateVersion.mock.calls.map(([call]) => call)).toEqual([
    { masterId: 'm-1', versionId: 'ver-1', dto: { name: '첫 이름' } },
    {
      masterId: 'm-1',
      versionId: 'ver-1',
      dto: {
        name: '둘째 이름',
        thumbnailFileId: 'p2',
        additionalImageFileIds: ['p1', 'p3'],
      },
    },
  ]);
  expect(result.current.draft.info.name).toBe('둘째 이름');
  expect(result.current.draft.photos).toEqual(['p2', 'p1', 'p3']);
  expect(result.current.state).toBe('saved');
});
