'use client';

import { useEffect, useRef, useState } from 'react';
import { useAlmondTemplate } from '@/lib/services/products';
import { cn } from '@/lib/utils/ui';
import { DEFAULT_COUNTRY, STOREFRONT_URL } from '../lib/almond-template-rules';
import {
  SIDE_DESIGN,
  SIDE_DRAWN,
  SIDE_READY,
  backPreviewUrl,
  readSideSignal,
} from '../lib/side-preview';
import { storefrontOrigin } from '../publish-page/preview-message';

const DRAW_TIMEOUT_MS = 20_000;

// 뒷면은 저장된 그림이 없어 스토어프론트의 편집기 그리기로 그린다. 프레임이 준비되면 시안을 보낸다
export function TemplateBackFrame({ templateId }: { templateId: string }) {
  const frameRef = useRef<HTMLIFrameElement>(null);
  const [ready, setReady] = useState(false);
  const [state, setState] = useState<'loading' | 'drawn' | 'failed'>('loading');
  const { data, isError } = useAlmondTemplate(templateId);
  const url = backPreviewUrl(STOREFRONT_URL, DEFAULT_COUNTRY);
  const origin = storefrontOrigin(STOREFRONT_URL);
  const design = data?.design;

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      const signal = readSideSignal(
        event,
        origin,
        frameRef.current?.contentWindow
      );
      if (!signal) return;

      if (signal === SIDE_READY) setReady(true);
      else setState(signal === SIDE_DRAWN ? 'drawn' : 'failed');
    };
    window.addEventListener('message', onMessage);

    return () => window.removeEventListener('message', onMessage);
  }, [origin]);

  useEffect(() => {
    if (!ready || !design || !origin) return;

    frameRef.current?.contentWindow?.postMessage(
      { type: SIDE_DESIGN, design },
      origin
    );
  }, [ready, design, origin]);

  useEffect(() => {
    if (state !== 'loading') return;

    const timer = setTimeout(() => setState('failed'), DRAW_TIMEOUT_MS);

    return () => clearTimeout(timer);
  }, [state]);

  const failed = !url || isError || state === 'failed';

  return (
    <div className="relative h-full w-full">
      {url && (
        <iframe
          ref={frameRef}
          src={url}
          title="뒷면 미리보기"
          className={cn(
            'h-full w-full border-0',
            (failed || state !== 'drawn') && 'invisible'
          )}
        />
      )}
      {(failed || state !== 'drawn') && (
        <p
          role="status"
          className="absolute inset-0 flex items-center justify-center text-[13px] text-gray-500"
        >
          {failed ? '뒷면을 불러오지 못했어요.' : '뒷면을 그리는 중…'}
        </p>
      )}
    </div>
  );
}
