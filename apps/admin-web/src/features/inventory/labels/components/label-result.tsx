'use client';

import { useRef, useState } from 'react';
import {
  labelSkipReasonText,
  type LabelSkipContext,
} from '@packages/domain-types/inventory-label';
import { Button } from '@/components/ui/button';
import type { LabelImageBatch } from '@/lib/api/domains/inventory/labels.client';
import { createLatestRequest } from '../lib/latest-request';
import { AFTER_PRINT_HINTS } from '../lib/label-print-document';
import { printLabelImages } from '../lib/print-labels';
import { LabelPreview } from './label-preview';

type Status =
  | { kind: 'printed'; labels: number }
  | { kind: 'error'; text: string }
  | null;

export function errorText(error: unknown): string {
  return error instanceof Error && error.message
    ? error.message
    : '라벨을 만들지 못했어요';
}

/** 미리보기(core 가 그린 그림)와 인쇄 상태. 입력이 바뀌면 `reset` 으로 미리보기를 버린다 — 옛 그림을 찍지 않게. */
export function useLabelResult() {
  const [preview, setPreview] = useState<LabelImageBatch | null>(null);
  const [status, setStatus] = useState<Status>(null);
  const [printing, setPrinting] = useState(false);
  const requests = useRef(createLatestRequest()).current;

  const reset = () => {
    requests.invalidate();
    setPreview(null);
    setStatus(null);
  };
  const load = async (make: () => Promise<LabelImageBatch>) => {
    const token = requests.begin();
    setPreview(null);
    setStatus(null);
    try {
      const batch = await make();
      if (requests.isCurrent(token)) setPreview(batch);
    } catch (error) {
      if (!requests.isCurrent(token)) return;
      setPreview(null);
      setStatus({ kind: 'error', text: errorText(error) });
    }
  };
  const print = async () => {
    if (!preview || preview.labels === 0) return;
    setPrinting(true);
    try {
      await printLabelImages(preview.images);
      setStatus({ kind: 'printed', labels: preview.labels });
    } catch (error) {
      setStatus({ kind: 'error', text: errorText(error) });
    } finally {
      setPrinting(false);
    }
  };
  return { preview, status, printing, reset, load, print };
}

export type LabelResultState = ReturnType<typeof useLabelResult>;

/** 미리보기·건너뛴 항목·인쇄 결과 문구. */
export function LabelResultView({
  result,
  context,
  nameOf,
}: {
  result: LabelResultState;
  context: LabelSkipContext;
  nameOf: (ref: string, code: string | null) => string;
}) {
  const { preview, status } = result;
  return (
    <>
      {preview ? (
        <section aria-label="미리보기" className="space-y-2">
          {preview.images.length ? (
            <LabelPreview images={preview.images} />
          ) : (
            <p className="text-sm text-destructive">찍을 라벨이 없어요</p>
          )}
          {preview.skipped.length ? (
            <ul className="text-sm text-amber-700">
              {preview.skipped.map((s) => (
                <li
                  key={s.ref}
                >{`${nameOf(s.ref, s.code)}: ${labelSkipReasonText(s.reason, context)}`}</li>
              ))}
            </ul>
          ) : null}
        </section>
      ) : null}
      {status?.kind === 'printed' ? (
        <div role="status" className="space-y-1 text-sm">
          <p>{`라벨 ${status.labels}장의 인쇄 창을 열었어요. 프린터에서 나왔는지 확인해 주세요.`}</p>
          <ul className="list-disc pl-5 text-muted-foreground">
            {AFTER_PRINT_HINTS.map((hint) => (
              <li key={hint}>{hint}</li>
            ))}
          </ul>
        </div>
      ) : null}
      {status?.kind === 'error' ? (
        <p role="alert" className="text-sm text-destructive">
          {status.text}
        </p>
      ) : null}
    </>
  );
}

/**
 * 미리보기 → 인쇄 두 버튼. 인쇄는 미리보기를 본 뒤에만 열린다.
 * `printDisabled` 는 미리보기를 만든 뒤 입력의 근거(예: 랙 목록)가 흔들렸을 때 남은 미리보기를 찍지 않게 막는다.
 */
export function LabelActions({
  result,
  onClose,
  onPreview,
  previewDisabled,
  previewPending,
  printDisabled = false,
}: {
  result: LabelResultState;
  onClose: () => void;
  onPreview: () => void;
  previewDisabled: boolean;
  previewPending: boolean;
  printDisabled?: boolean;
}) {
  const { preview, printing, print } = result;
  return (
    <>
      <Button variant="outline" onClick={onClose}>
        닫기
      </Button>
      <Button
        variant="outline"
        onClick={onPreview}
        disabled={previewDisabled || previewPending}
      >
        {previewPending ? '만드는 중…' : '미리보기'}
      </Button>
      <Button
        onClick={print}
        disabled={!preview || preview.labels === 0 || printing || printDisabled}
      >
        {preview ? `${preview.labels}장 인쇄` : '인쇄'}
      </Button>
    </>
  );
}
