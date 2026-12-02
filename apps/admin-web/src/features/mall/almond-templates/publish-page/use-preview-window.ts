'use client';

import { useEffect, useRef, useState } from 'react';
import {
  PREVIEW_WINDOW_NAME,
  isPreviewReady,
  previewDraftMessage,
  previewUrl,
  storefrontOrigin,
  type PreviewDraft,
} from './preview-message';

// 스토어프론트 미리보기 창을 열고, 창이 준비됐다고 알리면 지금 초안을 보낸다. 창이 열려 있는 동안 초안이 바뀌면 다시 보낸다
export function usePreviewWindow(
  draft: PreviewDraft,
  storefrontUrl: string,
  country: string,
  templateId: string
) {
  const windowRef = useRef<Window | null>(null);
  const draftRef = useRef(draft);
  const [ready, setReady] = useState(false);
  const origin = storefrontOrigin(storefrontUrl);
  const url = previewUrl(storefrontUrl, country, templateId);
  const serialized = JSON.stringify(draft);

  useEffect(() => {
    draftRef.current = draft;
  });

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      const target = windowRef.current;
      if (!origin || !target || !isPreviewReady(event, origin, target)) return;

      setReady(true);
      target.postMessage(previewDraftMessage(draftRef.current), origin);
    };
    window.addEventListener('message', onMessage);

    return () => window.removeEventListener('message', onMessage);
  }, [origin]);

  useEffect(() => {
    const target = windowRef.current;
    if (!ready || !origin || !target || target.closed) return;

    target.postMessage(previewDraftMessage(draftRef.current), origin);
  }, [serialized, ready, origin]);

  const open = () => {
    if (!url) return;

    // 미리보기 창이 window.opener 로 어드민 창에 준비 신호를 보내므로 noopener 로 열지 않는다
    const opened = window.open(url, PREVIEW_WINDOW_NAME);
    if (!opened) return;

    windowRef.current = opened;
    setReady(false);
  };

  return { url, open };
}
