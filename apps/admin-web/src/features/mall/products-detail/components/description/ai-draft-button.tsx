'use client';

import { type ChangeEvent, useEffect, useRef, useState } from 'react';
import { Sparkles } from 'lucide-react';
import { toast } from 'sonner';
import {
  type ProductInfoSuggestion,
  suggestLeftOut,
} from '@packages/product-description';
import { Button } from '@/components/ui/button';
import { PRODUCT_DESCRIPTION_IMAGE_CONTEXT_ID } from '@/lib/api/domains/files/upload.client';
import { useUploadFile } from '@/lib/api/domains/files/use-upload-file';
import { AiPhotoReviewDialog } from './ai-photo-review-dialog';
import {
  type DraftChunk,
  listDraftPhotos,
  readDraftPhotos,
  splitDraftPhotos,
  writeAiDraft,
} from './generate-ai-draft';
import { readPhotoPrints } from './read-photo-prints';
import { findSamePhotos } from './same-photos';
import { shrinkImageForAi } from './shrink-image';

/**
 * 이미지는 8장씩 나눠 분석하므로 API 제약상 더 올려도 되지만, 장수만큼 호출과 비용이
 * 늘어난다. 상세페이지 한 장에 30장을 넘길 일이 없어 여기서 끊는다.
 */
export const MAX_AI_DRAFT_IMAGES = 30;

const TOAST_ID = 'ai-product-description';

type Phase =
  | 'idle'
  | 'comparing'
  | 'uploading'
  | 'reading'
  | 'reviewing'
  | 'readingAgain'
  | 'writing';

const LABELS: Record<Phase, string> = {
  idle: '이미지로 상세페이지 생성',
  comparing: '같은 사진 찾는 중...',
  uploading: '이미지 업로드 중...',
  reading: '이미지 분석 중...',
  reviewing: '사진 확인 중...',
  readingAgain: '이미지 분석 중...',
  writing: 'AI 작성 중...',
};

type Props = {
  isOpen: boolean;
  disabled?: boolean;
  productName?: string;
  /** 고른 양식 ID. 없으면 서버의 기본 프롬프트를 쓴다. */
  presetId?: string;
  onGenerated: (
    markdown: string,
    suggestion: ProductInfoSuggestion,
    keywords: string[]
  ) => Promise<boolean>;
  onBusyChange: (isBusy: boolean) => void;
};

export function AiDraftButton({
  isOpen,
  disabled,
  productName,
  presetId,
  onGenerated,
  onBusyChange,
}: Props) {
  const uploadFile = useUploadFile();
  const inputRef = useRef<HTMLInputElement>(null);
  const running = useRef<AbortController | null>(null);
  const [phase, setPhase] = useState<Phase>('idle');
  const [chunks, setChunks] = useState<DraftChunk[]>([]);
  const [repeats, setRepeats] = useState<Map<number, number>>(new Map());
  const [toggled, setToggled] = useState<Map<number, boolean>>(new Map());
  const [writeError, setWriteError] = useState<string>();

  const isBusy = phase !== 'idle';
  const photos = listDraftPhotos(chunks, repeats);
  const suggested = suggestLeftOut(photos);
  const leftOut = photos
    .map(({ order }) => order)
    .filter((order) => toggled.get(order) ?? suggested.includes(order));

  useEffect(() => {
    onBusyChange(isBusy);

    return () => onBusyChange(false);
  }, [isBusy, onBusyChange]);

  const finish = () => {
    running.current?.abort();
    running.current = null;
    setPhase('idle');
    setChunks([]);
    setRepeats(new Map());
    setToggled(new Map());
    setWriteError(undefined);
  };

  useEffect(
    () => () => {
      if (running.current) {
        finish();
        toast.dismiss(TOAST_ID);
      }
    },
    [isOpen]
  );

  const uploadAndRead = async (files: File[]) => {
    const controller = new AbortController();
    const { signal } = controller;
    running.current = controller;

    // 분석이 오래 걸려 버튼 라벨만으로는 멈춘 건지 도는 건지 알 수 없다.
    // 경과 초와 현재 단계를 갱신하는 로딩 토스트로 진행 중임을 계속 보여준다.
    let elapsed = 0;
    let heading = '같은 사진이 있는지 보고 있어요.';

    const render = () => {
      if (!signal.aborted) {
        toast.loading(heading, {
          id: TOAST_ID,
          description: elapsed > 0 ? `${elapsed}초 경과` : undefined,
        });
      }
    };
    const ticker = setInterval(() => {
      elapsed += 1;
      render();
    }, 1000);

    setPhase('comparing');
    render();

    try {
      const prints = await readPhotoPrints(files, signal).catch(() => []);

      if (signal.aborted) {
        return;
      }

      setRepeats(findSamePhotos(prints));
      setPhase('uploading');
      heading = `이미지 ${files.length}장 업로드 중...`;
      render();

      // Claude 는 8000px 를 넘는 이미지를 거부한다. 상세 이미지는 세로로 길어 흔히
      // 넘으므로 업로드 전에 줄인다 (자세한 배경은 shrink-image.ts).
      const uploads = await Promise.all(
        files.map(async (file) => {
          const shrunk = await shrinkImageForAi(file);

          if (signal.aborted) {
            throw new Error('aborted');
          }

          // AI 입력용으로 이미 줄였으므로 webp 재변환을 태우지 않는다.
          return uploadFile(shrunk, {
            contextId: PRODUCT_DESCRIPTION_IMAGE_CONTEXT_ID,
            isPublic: true,
            compress: false,
            signal,
          });
        })
      );

      if (signal.aborted) {
        return;
      }

      setPhase('reading');

      const read = await readDraftPhotos(
        splitDraftPhotos(uploads.map(({ id }) => id)),
        {
          productName,
          signal,
          onProgress: (done, total) => {
            heading = `이미지 분석 중... (${done}/${total})`;
            render();
          },
        }
      );

      if (signal.aborted) {
        return;
      }

      setChunks(read);
      setPhase('reviewing');
      toast.dismiss(TOAST_ID);
    } catch (err) {
      if (!signal.aborted) {
        toast.error(
          err instanceof Error ? err.message : 'AI 초안 생성에 실패했습니다.',
          { id: TOAST_ID }
        );
        finish();
      }
    } finally {
      clearInterval(ticker);
    }
  };

  const onFileChange = (event: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files ?? []);
    event.target.value = '';

    if (files.length === 0) {
      return;
    }

    // 업로드 전에 막는다 — 초과분까지 S3 에 올린 뒤 서버에서 400 을 받으면 시간·용량 낭비.
    if (files.length > MAX_AI_DRAFT_IMAGES) {
      toast.error(
        `이미지는 한 번에 최대 ${MAX_AI_DRAFT_IMAGES}장까지 선택할 수 있습니다.`,
        {
          description: `${files.length}장을 고르셨습니다. 나눠서 생성해주세요.`,
        }
      );

      return;
    }

    void uploadAndRead(files);
  };

  const readAgain = async () => {
    const signal = running.current?.signal;

    if (!signal) {
      return;
    }

    setPhase('readingAgain');

    const read = await readDraftPhotos(chunks, { productName, signal }).catch(
      () => null
    );

    if (read && !signal.aborted) {
      setChunks(read);
      setPhase('reviewing');
    }
  };

  const write = async () => {
    const signal = running.current?.signal;

    if (!signal) {
      return;
    }

    setPhase('writing');
    setWriteError(undefined);

    try {
      const { markdown, truncated, suggestion, keywords, unplaced } =
        await writeAiDraft(chunks, leftOut, { productName, presetId, signal });

      if (signal.aborted) {
        return;
      }

      setChunks([]);

      const isApplied = await onGenerated(markdown, suggestion, keywords);
      finish();

      if (isApplied) {
        toast.success('AI 초안을 넣었어요.', {
          id: TOAST_ID,
          description: [
            unplaced.length > 0
              ? `사진 ${unplaced.length}장은 넣지 못했어요. 직접 넣어 주세요.`
              : null,
            truncated
              ? '글이 길어 뒷부분이 잘렸을 수 있어요. 내용을 확인해 주세요.'
              : '내용과 사진 자리를 확인하고 다듬어 주세요.',
          ]
            .filter(Boolean)
            .join(' '),
        });
      }
    } catch (err) {
      if (!signal.aborted) {
        setWriteError(
          err instanceof Error ? err.message : '글을 쓰지 못했어요.'
        );
        setPhase('reviewing');
      }
    }
  };

  const toggle = (order: number) =>
    setToggled((current) =>
      new Map(current).set(order, !leftOut.includes(order))
    );

  return (
    <>
      <Button
        type="button"
        variant="default"
        size="sm"
        disabled={disabled || isBusy}
        onClick={() => inputRef.current?.click()}
      >
        <Sparkles data-icon="inline-start" />
        {LABELS[phase]}
      </Button>
      <input
        ref={inputRef}
        type="file"
        accept="image/jpeg,image/png,image/gif,image/webp"
        multiple
        hidden
        onChange={onFileChange}
      />
      {photos.length > 0 ? (
        <AiPhotoReviewDialog
          photos={photos}
          leftOut={leftOut}
          working={
            phase === 'writing'
              ? 'writing'
              : phase === 'readingAgain'
                ? 'reading'
                : null
          }
          readError={chunks.find(({ error }) => error)?.error}
          writeError={writeError}
          onToggle={toggle}
          onReadAgain={() => void readAgain()}
          onWrite={() => void write()}
          onCancel={finish}
        />
      ) : null}
    </>
  );
}
