'use client';

import { type ChangeEvent, useEffect, useRef, useState } from 'react';
import { ImagePlus } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { PRODUCT_DESCRIPTION_IMAGE_CONTEXT_ID } from '@/lib/api/domains/files/upload.client';
import { useUploadFile } from '@/lib/api/domains/files/use-upload-file';
import { type CompressOptions } from '@packages/image-compress';
import { createProductImageDirective } from '@packages/product-description';

/**
 * 상세설명 이미지는 세로로 길어서 긴 변(=세로) 기준으로 줄이면 가로 해상도가
 * 뭉개진다. 가로폭만 기준으로 줄인다(본문 노출 폭 대비 레티나 2x 여유).
 */
const DESCRIPTION_IMAGE_COMPRESS: CompressOptions = {
  measure: 'width',
  maxEdge: 1600,
};

type Props = {
  isOpen: boolean;
  disabled?: boolean;
  onInsert: (markdown: string) => void;
  onBusyChange: (isBusy: boolean) => void;
};

export function MarkdownImageUploadButton({
  isOpen,
  disabled,
  onInsert,
  onBusyChange,
}: Props) {
  const uploadFile = useUploadFile();
  const inputRef = useRef<HTMLInputElement>(null);
  const running = useRef<AbortController | null>(null);
  const [uploading, setUploading] = useState(false);

  useEffect(() => {
    onBusyChange(uploading);

    return () => onBusyChange(false);
  }, [uploading, onBusyChange]);

  useEffect(
    () => () => {
      running.current?.abort();
      setUploading(false);
    },
    [isOpen]
  );

  const onFileChange = async (event: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files ?? []);
    event.target.value = '';
    if (files.length === 0) return;

    const controller = new AbortController();
    const { signal } = controller;
    running.current = controller;
    setUploading(true);
    const results = await Promise.allSettled(
      files.map((file) =>
        uploadFile(file, {
          contextId: PRODUCT_DESCRIPTION_IMAGE_CONTEXT_ID,
          isPublic: true,
          compress: DESCRIPTION_IMAGE_COMPRESS,
          signal,
        })
      )
    );

    if (signal.aborted) {
      return;
    }

    setUploading(false);

    const directives = results.flatMap((result, index) =>
      result.status === 'fulfilled'
        ? [
            createProductImageDirective({
              fileId: result.value.id,
              alt: files[index].name,
            }),
          ]
        : []
    );
    const failed = results.length - directives.length;

    if (directives.length > 0) {
      onInsert(directives.join('\n'));
      toast.success(
        `상세설명 이미지 ${directives.length}장이 업로드되었습니다.`
      );
    }

    if (failed > 0) {
      toast.error(`이미지 ${failed}장 업로드에 실패했습니다.`);
    }
  };

  return (
    <>
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={disabled || uploading}
        onClick={() => inputRef.current?.click()}
      >
        <ImagePlus data-icon="inline-start" />
        {uploading ? '업로드 중...' : '이미지'}
      </Button>
      <input
        ref={inputRef}
        type="file"
        accept="image/*"
        multiple
        hidden
        onChange={onFileChange}
      />
    </>
  );
}
