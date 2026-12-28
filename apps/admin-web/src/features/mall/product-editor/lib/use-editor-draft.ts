'use client';

import { useCallback, useRef, useState } from 'react';
import { NO_OVERLAP, findOverlap } from '../model/editor-diff';
import {
  followDraft,
  followVersion,
  toEditorDraft,
  toEditorForm,
  type EditorDraft,
} from '../model/editor-draft';
import { forgetGone } from '../model/option-values';
import type { EditorForm, LoadedEditor } from './save-plan';

export function useEditorDraft(loaded: LoadedEditor) {
  const [draft, setDraft] = useState(() => toEditorDraft(loaded));
  const [overlap, setOverlap] = useState(NO_OVERLAP);
  const latest = useRef(draft);
  const latestOverlap = useRef(overlap);

  const update = useCallback((change: (draft: EditorDraft) => EditorDraft) => {
    latest.current = change(latest.current);
    setDraft(latest.current);
  }, []);

  const getDraft = useCallback(() => latest.current, []);
  const getOverlap = useCallback(() => latestOverlap.current, []);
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

  const follow = useCallback(
    (fresh: LoadedEditor['version']) =>
      update((current) => followVersion(current, loaded.version, fresh)),
    [loaded.version, update]
  );

  const followClaimed = useCallback(
    (fresh: LoadedEditor) => {
      const mine = latest.current;
      const merged = followDraft(mine, loaded, fresh);

      update(() => merged);
      latestOverlap.current = findOverlap(loaded, fresh, mine, merged);
      setOverlap(latestOverlap.current);
    },
    [loaded, update]
  );

  const markGone = useCallback(() => {
    const sent = latest.current.gone;

    return () =>
      update((current) => ({
        ...current,
        gone: forgetGone(current.gone, sent),
      }));
  }, [update]);

  return {
    draft,
    update,
    getDraft,
    getForm,
    updateForm,
    markGone,
    followVersion: follow,
    followDraft: followClaimed,
    overlap,
    getOverlap,
  };
}
