'use client';

import { useCallback, useRef, useState } from 'react';
import {
  toEditorDraft,
  toEditorForm,
  type EditorDraft,
} from '../model/editor-draft';
import { forgetGone } from '../model/option-values';
import {
  recoverRow,
  recoverRows,
  type Recoveries,
  type Recovery,
} from '../model/stock-links';
import type { EditorForm, LoadedEditor } from './save-plan';

function recoverReturned(
  previous: EditorDraft,
  next: EditorDraft,
  missed: Map<string, Recovery>
): EditorDraft {
  if (missed.size === 0 || next.rows === previous.rows) {
    return next;
  }

  const keys = new Set(previous.rows.map((row) => row.key));

  const rows = next.rows.map((row) => {
    const found =
      row.variantId && !keys.has(row.key)
        ? missed.get(row.variantId)
        : undefined;

    if (!row.variantId || !found) {
      return row;
    }

    missed.delete(row.variantId);

    return recoverRow(row, found);
  });

  return { ...next, rows };
}

export function useEditorDraft(loaded: LoadedEditor) {
  const [draft, setDraft] = useState(() => toEditorDraft(loaded));
  const latest = useRef(draft);
  const missed = useRef(new Map<string, Recovery>());

  const update = useCallback((change: (draft: EditorDraft) => EditorDraft) => {
    latest.current = recoverReturned(
      latest.current,
      change(latest.current),
      missed.current
    );
    setDraft(latest.current);
  }, []);

  const getDraft = useCallback(() => latest.current, []);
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

  const recover = useCallback(
    (recoveries: Recoveries) => {
      const shownIds = new Set(latest.current.rows.map((row) => row.variantId));

      for (const [variantId, found] of recoveries) {
        if (!shownIds.has(variantId)) {
          missed.current.set(variantId, found);
        }
      }

      update((current) => ({
        ...current,
        rows: recoverRows(current.rows, recoveries),
        gone: new Map(
          [...current.gone].map(([key, entry]) => {
            const [row] = recoverRows([entry.row], recoveries);

            return [key, row === entry.row ? entry : { ...entry, row }];
          })
        ),
      }));
    },
    [update]
  );

  return { draft, update, getDraft, getForm, updateForm, markGone, recover };
}
