'use client';

import { useCallback, useRef, useState } from 'react';
import {
  toEditorDraft,
  toEditorForm,
  type EditorDraft,
} from '../model/editor-draft';
import { forgetGone } from '../model/option-values';
import { fillLinks, type FoundLinks } from '../model/stock-links';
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

  const markGone = useCallback(() => {
    const sent = latest.current.gone;

    return () =>
      update((current) => ({
        ...current,
        gone: forgetGone(current.gone, sent),
      }));
  }, [update]);

  const linkRows = useCallback(
    (found: FoundLinks) =>
      update((current) => ({
        ...current,
        rows: fillLinks(current.rows, found),
        gone: new Map(
          [...current.gone].map(([key, entry]) => {
            const [row] = fillLinks([entry.row], found);

            return [key, row === entry.row ? entry : { ...entry, row }];
          })
        ),
      })),
    [update]
  );

  return { draft, update, getForm, updateForm, markGone, linkRows };
}
