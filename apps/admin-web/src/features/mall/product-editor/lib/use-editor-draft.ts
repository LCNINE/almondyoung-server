'use client';

import { useCallback, useRef, useState } from 'react';
import {
  toEditorDraft,
  toEditorForm,
  type EditorDraft,
} from '../model/editor-draft';
import { dropGone as dropGoneRows } from '../model/option-values';
import type { EditorForm, LoadedEditor } from './save-plan';

export function useEditorDraft(loaded: LoadedEditor) {
  const [draft, setDraft] = useState(() => toEditorDraft(loaded));
  const latest = useRef(draft);

  const update = useCallback((change: (draft: EditorDraft) => EditorDraft) => {
    latest.current = change(latest.current);
    setDraft(latest.current);
  }, []);

  const getForm = useCallback(() => toEditorForm(latest.current), []);

  const updateForm = useCallback(
    (change: (form: EditorForm) => EditorForm) =>
      update((current) => {
        const form = toEditorForm(current);
        const next = change(form);

        return next === form
          ? current
          : { ...current, groups: next.groups, rows: next.rows };
      }),
    [update]
  );

  const dropGone = useCallback(
    (keptKeys: ReadonlySet<string>) =>
      update((current) => ({
        ...current,
        gone: dropGoneRows(current.gone, keptKeys),
      })),
    [update]
  );

  return { draft, update, getForm, updateForm, dropGone };
}
