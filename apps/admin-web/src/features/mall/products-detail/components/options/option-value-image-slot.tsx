'use client';

import { type ChangeEvent, useCallback, useEffect, useRef, useState } from 'react';
import { ImagePlus, X } from 'lucide-react';
import { CropDialog } from '@/components/common/image-gallery-field/crop-dialog';
import { Spinner } from '@/components/ui/spinner';
import { PRODUCT_IMAGE_CONTEXT_ID } from '@/lib/api/domains/files/upload.client';
import { resolvePublicFileUrl } from '@/lib/utils/file-url';

export function OptionValueImageSlot({
  value,
  onChange,
  disabled,
  label,
  onUploadingChange,
}: {
  value: string | null;
  onChange: (fileId: string | null) => void;
  disabled?: boolean;
  label: string;
  onUploadingChange: (uploading: boolean) => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [pendingFile, setPendingFile] = useState<File | null>(null);
  const src = resolvePublicFileUrl(value);
  const uploading = pendingFile !== null;

  const onFileChange = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;

    setPendingFile(file);
  };

  const onUploadingChangeRef = useRef(onUploadingChange);
  onUploadingChangeRef.current = onUploadingChange;

  // 창이 닫힐 때뿐 아니라 칸이 사라져도 부모 저장 버튼 잠금을 한 번만 푼다
  useEffect(() => {
    if (!uploading) return;

    onUploadingChangeRef.current(true);

    return () => onUploadingChangeRef.current(false);
  }, [uploading]);

  const closeCrop = useCallback(() => setPendingFile(null), []);

  if (src) {
    return (
      <div className="relative size-14 shrink-0">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={src}
          alt={label}
          className="size-14 rounded-md border object-cover"
        />
        <button
          type="button"
          aria-label={`${label} 사진 빼기`}
          disabled={disabled}
          onClick={() => onChange(null)}
          className="absolute -right-1.5 -top-1.5 flex size-5 items-center justify-center rounded-full border bg-background text-muted-foreground shadow-sm hover:text-foreground disabled:opacity-50"
        >
          <X className="size-3" />
        </button>
      </div>
    );
  }

  return (
    <>
      <button
        type="button"
        aria-label={`${label} 사진 넣기`}
        disabled={disabled || uploading}
        onClick={() => inputRef.current?.click()}
        className="flex size-14 shrink-0 flex-col items-center justify-center gap-0.5 rounded-md border border-dashed bg-background text-[11px] text-muted-foreground hover:border-foreground/40 hover:text-foreground disabled:opacity-50"
      >
        {uploading ? (
          <Spinner size="sm" />
        ) : (
          <>
            <ImagePlus className="size-4" />
            사진
          </>
        )}
      </button>
      <input
        ref={inputRef}
        type="file"
        accept="image/*"
        hidden
        onChange={onFileChange}
      />
      <CropDialog
        file={pendingFile}
        contextId={PRODUCT_IMAGE_CONTEXT_ID}
        aspect={1}
        maxSide={1000}
        confirmLabel="이대로 넣기"
        description="쇼핑몰에는 정사각으로 보여요. 끌어서 위치를 맞추고 아래에서 확대할 수 있어요."
        onClose={closeCrop}
        onCropped={onChange}
      />
    </>
  );
}
