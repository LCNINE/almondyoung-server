'use client';

import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { ListDialog } from '@/features/order/history/components/list/list-dialog';
import { almondTemplatesClient } from '@/lib/api/domains/products/almond-templates.client';
import type { AdminAlmondTemplateDto } from '@/lib/types/dto/products';
import { cn } from '@/lib/utils/ui';
import {
  ALMOND_TEMPLATE_STATUS_LABELS,
  almondTemplateKindLabel,
} from '../lib/almond-template-rules';
import { TemplateBackFrame } from './template-back-frame';

const SIDES = [
  { value: 'front', label: '앞면' },
  { value: 'back', label: '뒷면' },
] as const;

export function TemplatePreviewDialog({
  templates,
  templateId,
  onMove,
  onClose,
}: {
  templates: readonly AdminAlmondTemplateDto[];
  templateId: string;
  onMove: (id: string) => void;
  onClose: () => void;
}) {
  const [side, setSide] = useState<'front' | 'back'>('front');
  const index = templates.findIndex((t) => t.id === templateId);
  const template = templates[index];
  if (!template) return null;

  const move = (step: number) => {
    const next = templates[index + step];
    if (!next) return;

    setSide('front');
    onMove(next.id);
  };

  return (
    <ListDialog
      title={template.title}
      onClose={onClose}
      className="sm:max-w-[760px]"
      footer={
        <>
          <Button
            variant="outline"
            size="sm"
            disabled={index === 0}
            onClick={() => move(-1)}
          >
            이전
          </Button>
          <Button
            variant="outline"
            size="sm"
            disabled={index === templates.length - 1}
            onClick={() => move(1)}
          >
            다음
          </Button>
          <Button variant="outline" size="sm" onClick={onClose}>
            닫기
          </Button>
        </>
      }
    >
      <div className="flex h-10 items-center justify-between gap-3">
        <span className="text-[13px]">
          {almondTemplateKindLabel(template.kind)} · {template.size}mm ·{' '}
          {template.printsBack ? '양면' : '단면'} ·{' '}
          {ALMOND_TEMPLATE_STATUS_LABELS[template.status]}
        </span>
        {template.printsBack && (
          <div className="flex gap-1">
            {SIDES.map((item) => (
              <button
                key={item.value}
                type="button"
                aria-pressed={side === item.value}
                onClick={() => setSide(item.value)}
                className={cn(
                  'h-7 min-w-[64px] cursor-pointer rounded-[3px] border bg-white px-3 text-[13px]',
                  side === item.value
                    ? 'border-gray-700 font-bold text-gray-900'
                    : 'border-gray-300 text-gray-600'
                )}
              >
                {item.label}
              </button>
            ))}
          </div>
        )}
      </div>
      <div className="h-[min(60vh,520px)] bg-[#f0f1f3] p-4">
        {side === 'back' && template.printsBack ? (
          <TemplateBackFrame key={template.id} templateId={template.id} />
        ) : (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            key={template.id}
            src={almondTemplatesClient.thumbnailUrl(
              template.id,
              template.updatedAt
            )}
            alt={`${template.title} 앞면`}
            className="h-full w-full object-contain"
          />
        )}
      </div>
    </ListDialog>
  );
}
