'use client';

import { useState, type ChangeEvent } from 'react';
import { Globe } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  INTERIOR_TOUR_SITE_CONTEXT_ID,
  uploadFileToFileService,
} from '@/lib/api/domains/files/upload.client';
import { extractInteriorSite } from '@/lib/api/domains/products/interior-tours.client';

export type SiteValue = { url: string; fileName: string; sizeBytes: number };

type Props = {
  value: SiteValue | null;
  onChange: (value: SiteValue | null) => void;
  onBusyChange: (busy: boolean) => void;
};

const MAX_BYTES = 104857600;
const SITE_FILE_ID = /\/interior\/sites\/([0-9a-f-]{36})\/index\.html$/i;
const ZIP_MIME = 'application/zip';

function megabytes(bytes: number): string {
  return `${(bytes / 1048576).toFixed(1)}MB`;
}

function problemOf(file: File): string | null {
  if (!file.name.toLowerCase().endsWith('.zip')) {
    return 'zip 파일만 올릴 수 있습니다.';
  }

  if (file.size > MAX_BYTES) {
    return '100MB 이하만 올릴 수 있습니다.';
  }

  return null;
}

function downloadHrefOf(siteUrl: string): string | null {
  const fileId = siteUrl.match(SITE_FILE_ID)?.[1];

  return fileId ? `/api/proxy/file/files/${fileId}/open?download=true` : null;
}

export function SiteField({ value, onChange, onBusyChange }: Props) {
  const [phase, setPhase] = useState<'idle' | 'uploading' | 'extracting'>(
    'idle'
  );
  const [problem, setProblem] = useState('');

  const busy = phase !== 'idle';
  const statusText = phase === 'uploading' ? '올리는 중…' : '푸는 중…';
  const downloadHref = value ? downloadHrefOf(value.url) : null;

  const handleFile = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';

    if (!file) {
      return;
    }

    const found = problemOf(file);

    if (found) {
      setProblem(found);

      return;
    }

    setProblem('');
    setPhase('uploading');
    onBusyChange(true);

    try {
      const sendable = file.type
        ? file
        : new File([file], file.name, { type: ZIP_MIME });
      const uploaded = await uploadFileToFileService(sendable, {
        contextId: INTERIOR_TOUR_SITE_CONTEXT_ID,
        isPublic: true,
        compress: false,
      });

      setPhase('extracting');

      const site = await extractInteriorSite(uploaded.id);

      onChange({
        url: site.siteUrl,
        fileName: site.fileName,
        sizeBytes: site.sizeBytes,
      });
    } catch (error) {
      setProblem(
        error instanceof Error
          ? error.message
          : '투어 사이트를 올리지 못했습니다.'
      );
    } finally {
      setPhase('idle');
      onBusyChange(false);
    }
  };

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <span className="text-sm font-medium">
          투어 사이트 (zip, 최대 100MB)
        </span>
        <span className="text-muted-foreground text-xs">
          선택 · 없으면 사진 탭만 보입니다
        </span>
      </div>

      {!value ? (
        <label className="bg-muted/40 flex cursor-pointer flex-col items-center gap-2 rounded-lg border border-dashed p-6 text-center">
          <input
            type="file"
            accept=".zip,application/zip,application/x-zip-compressed"
            className="sr-only"
            disabled={busy}
            onChange={handleFile}
          />
          <Globe className="text-muted-foreground size-6" />
          <span className="text-sm font-medium">
            {busy ? statusText : 'zip 파일을 눌러서 고르세요'}
          </span>
        </label>
      ) : (
        <div className="flex flex-wrap items-center gap-3 rounded-lg border p-3.5">
          <div className="bg-muted flex size-10 items-center justify-center rounded-md">
            <Globe className="text-muted-foreground size-5" />
          </div>
          <div className="min-w-0 flex-1">
            <div className="truncate text-sm font-medium">{value.fileName}</div>
            <div className="text-muted-foreground text-xs">
              {megabytes(value.sizeBytes)} · {busy ? statusText : '업로드 완료'}
            </div>
          </div>
          {downloadHref && (
            <a
              href={downloadHref}
              download={value.fileName}
              className="hover:bg-accent flex h-8 items-center rounded-md border px-3 text-xs"
            >
              내려받기
            </a>
          )}
          <label className="hover:bg-accent flex h-8 cursor-pointer items-center rounded-md border px-3 text-xs">
            <input
              type="file"
              accept=".zip,application/zip,application/x-zip-compressed"
              className="sr-only"
              disabled={busy}
              onChange={handleFile}
            />
            다시 올리기
          </label>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={busy}
            onClick={() => onChange(null)}
          >
            지우기
          </Button>
        </div>
      )}

      {problem && <p className="text-destructive text-sm">{problem}</p>}
    </div>
  );
}
