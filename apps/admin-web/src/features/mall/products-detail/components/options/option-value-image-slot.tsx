'use client';

import { type ChangeEvent, useRef, useState } from 'react';
import { ImagePlus, X } from 'lucide-react';
import { toast } from 'sonner';
import { Spinner } from '@/components/ui/spinner';
import {
  PRODUCT_IMAGE_CONTEXT_ID,
  uploadFileToFileService,
} from '@/lib/api/domains/files/upload.client';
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
  const [uploading, setUploading] = useState(false);
  const src = resolvePublicFileUrl(value);

  const onFileChange = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;

    setUploading(true);
    onUploadingChange(true);
    try {
      const upload = await uploadFileToFileService(file, {
        contextId: PRODUCT_IMAGE_CONTEXT_ID,
        isPublic: true,
      });
      onChange(upload.id);
    } catch (error) {
      toast.error(
        error instanceof Error ? error.message : '사진을 올리지 못했어요.'
      );
    } finally {
      setUploading(false);
      onUploadingChange(false);
    }
  };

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
    </>
  );
}
