'use client';

import { Check, CircleAlert, ImageIcon, Loader2, X } from 'lucide-react';
import type { AdminAlmondTemplateDetailDto } from '@/lib/types/dto/products';
import { formatDateTime } from '@/lib/utils/date';
import { cn } from '@/lib/utils/ui';
import {
  ALMOND_TEMPLATE_STATUS_LABELS,
  almondTemplateKindLabel,
} from '../lib/almond-template-rules';
import type { CheckItem, CheckTone } from './check-verdict';

const TONE_ICON: Record<CheckTone, typeof Check> = {
  ok: Check,
  warn: CircleAlert,
  fail: X,
  pending: Loader2,
};

const TONE_CLASS: Record<CheckTone, string> = {
  ok: 'text-green-700',
  warn: 'text-amber-600',
  fail: 'text-destructive',
  pending: 'text-muted-foreground animate-spin',
};

export function TemplateCard({
  template,
  thumbnailUrl,
}: {
  template: AdminAlmondTemplateDetailDto;
  thumbnailUrl: string;
}) {
  const sides = template.printsBack === false ? '단면' : '양면';

  return (
    <div className="overflow-hidden rounded-xl border">
      <div className="bg-muted relative aspect-[4/3]">
        <div className="text-muted-foreground flex h-full items-center justify-center">
          <ImageIcon className="h-6 w-6" />
        </div>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={thumbnailUrl}
          alt=""
          className="absolute inset-0 h-full w-full object-contain p-3"
        />
      </div>
      <div className="flex flex-col gap-1 px-4 py-3 text-sm">
        <div className="font-medium">{template.title}</div>
        <div className="text-muted-foreground text-xs">
          {almondTemplateKindLabel(template.kind)} · {template.size}mm · {sides}{' '}
          · {ALMOND_TEMPLATE_STATUS_LABELS[template.status]}
        </div>
        <div className="text-muted-foreground text-xs">
          마지막 저장 {formatDateTime(template.updatedAt)}
        </div>
      </div>
    </div>
  );
}

function CheckList({ title, items }: { title: string; items: CheckItem[] }) {
  return (
    <section>
      <h3 className="mb-2 text-sm font-semibold">{title}</h3>
      <ul className="divide-y rounded-xl border">
        {items.map((item, i) => {
          const Icon = TONE_ICON[item.tone];

          return (
            <li
              key={`${i}-${item.text}`}
              className="flex gap-2.5 px-4 py-3 text-sm"
            >
              <Icon
                className={cn('mt-0.5 h-4 w-4 shrink-0', TONE_CLASS[item.tone])}
              />
              <div className="min-w-0">
                <div className={cn(item.tone === 'fail' && 'text-destructive')}>
                  {item.text}
                </div>
                {item.detail && (
                  <div className="text-muted-foreground mt-0.5 text-xs">
                    {item.detail}
                  </div>
                )}
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

export function StepCheck({
  template,
  thumbnailUrl,
  print,
  wowpress,
}: {
  template: AdminAlmondTemplateDetailDto;
  thumbnailUrl: string;
  print: CheckItem[];
  wowpress: CheckItem[];
}) {
  return (
    <div className="grid gap-6 md:grid-cols-[260px_1fr]">
      <TemplateCard template={template} thumbnailUrl={thumbnailUrl} />
      <div className="flex flex-col gap-5">
        <CheckList title="인쇄 전 확인" items={print} />
        <CheckList title="와우프레스로 만들 수 있는지" items={wowpress} />
      </div>
    </div>
  );
}
