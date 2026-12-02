'use client';

import { ExternalLink, ImageIcon, Sparkles } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { won } from '../publish/publish-model';
import type { DetailBlock } from './kind-defaults';
import { DESCRIPTION_MAX } from './page-draft';

interface StepPreviewProps {
  thumbnailUrl: string;
  name: string;
  prices: number[];
  shippingText: string;
  shippingGroupName: string;
  blocks: DetailBlock[];
  previewAvailable: boolean;
  onOpenPreview: () => void;
  problems: string[];
  pending: number;
  description: string;
  onDescriptionChange: (value: string) => void;
  aiAvailable: boolean;
  aiRunning: boolean;
  onAiDraft: () => void;
}

function Summary({
  prices,
  shippingGroupName,
}: {
  prices: number[];
  shippingGroupName: string;
}) {
  const min = prices.length ? Math.min(...prices) : 0;
  const max = prices.length ? Math.max(...prices) : 0;
  const range =
    prices.length === 0
      ? '-'
      : min === max
        ? won(min)
        : `${won(min)}~${won(max)}`;
  const lines = [
    '상품 1개를 만들어요',
    `조합 ${prices.length}개 · ${range}`,
    `배송비 그룹 ${shippingGroupName}`,
    `자동 발주 조합 ${prices.length}개를 연결해요`,
    '게시하면 바로 보여요',
  ];

  return (
    <section className="rounded-xl border p-4">
      <h3 className="mb-2 text-sm font-semibold">이렇게 게시돼요</h3>
      <ul className="flex flex-col gap-1.5 text-sm">
        {lines.map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
      <p className="text-muted-foreground mt-3 text-xs">
        상품 페이지는 게시하고 15분쯤 지나야 열려요. 바로 열면 아직 안 보일 수
        있어요.
      </p>
    </section>
  );
}

export function StepPreview({
  thumbnailUrl,
  name,
  prices,
  shippingText,
  shippingGroupName,
  blocks,
  previewAvailable,
  onOpenPreview,
  problems,
  pending,
  description,
  onDescriptionChange,
  aiAvailable,
  aiRunning,
  onAiDraft,
}: StepPreviewProps) {
  const notReady = [
    ...problems,
    ...(pending > 0 ? [`견적을 불러오는 조합이 ${pending}개 남았어요`] : []),
  ];

  return (
    <div className="grid gap-6 text-sm md:grid-cols-[240px_1fr]">
      <div className="flex flex-col gap-2">
        <div className="overflow-hidden rounded-xl border">
          <div className="bg-muted relative aspect-square">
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
          <div className="px-3 py-2.5">
            <div className="truncate">{name}</div>
            <div className="mt-1 font-bold">
              {prices.length ? `${won(Math.min(...prices))}부터` : '-'}
            </div>
            <div className="text-muted-foreground mt-0.5 text-xs">
              {shippingText}
            </div>
          </div>
        </div>
        <p className="text-muted-foreground text-xs">
          고객 목록에는 이렇게 보여요.
        </p>
      </div>

      <div className="flex flex-col gap-5">
        <section className="rounded-xl border p-4">
          <div className="mb-2 flex items-center justify-between gap-2">
            <h3 className="text-sm font-semibold">상세 페이지 구성</h3>
            <Button
              variant="outline"
              size="sm"
              disabled={!previewAvailable}
              onClick={onOpenPreview}
            >
              새 창에서 미리보기
              <ExternalLink className="ml-1 h-3.5 w-3.5" />
            </Button>
          </div>
          <ol className="flex flex-col divide-y">
            {blocks.map((block) => (
              <li
                key={block.title}
                className="flex items-center justify-between gap-3 py-2"
              >
                <div>
                  <div>{block.title}</div>
                  <div className="text-muted-foreground text-xs">
                    {block.note}
                  </div>
                </div>
                <Badge
                  variant={block.tag === '직접 작성' ? 'default' : 'secondary'}
                >
                  {block.tag}
                </Badge>
              </li>
            ))}
          </ol>
          {!previewAvailable && (
            <p className="text-muted-foreground mt-2 text-xs">
              스토어프론트 주소가 없어 미리보기를 열 수 없어요.
            </p>
          )}
        </section>

        <section className="rounded-xl border p-4">
          <Label
            htmlFor="publish-description"
            className="mb-2 block text-sm font-semibold"
          >
            상세에 덧붙일 내용
          </Label>
          <Textarea
            id="publish-description"
            value={description}
            rows={6}
            maxLength={DESCRIPTION_MAX}
            placeholder="어울리는 샵이나 쓰기 좋은 상황을 적어 주세요. 마크다운을 쓸 수 있어요."
            onChange={(e) => onDescriptionChange(e.target.value)}
          />
          <p className="text-muted-foreground mt-1 text-right text-xs tabular-nums">
            {description.length}/{DESCRIPTION_MAX}
          </p>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            {aiAvailable && (
              <Button
                variant="outline"
                size="sm"
                disabled={aiRunning}
                onClick={onAiDraft}
              >
                <Sparkles className="mr-1 h-3.5 w-3.5" />
                {aiRunning ? '초안을 쓰는 중…' : 'AI로 초안 쓰기'}
              </Button>
            )}
            <Button
              variant="outline"
              size="sm"
              disabled={description.length === 0 || aiRunning}
              onClick={() => onDescriptionChange('')}
            >
              지우기
            </Button>
          </div>
          <p className="text-muted-foreground mt-2 text-xs">
            비워 둬도 게시할 수 있어요. 주문제작 안내·사양표 같은 공통 부분은
            바꿀 수 없어요.
          </p>
        </section>

        <Summary prices={prices} shippingGroupName={shippingGroupName} />

        {notReady.length > 0 && (
          <ul className="text-destructive flex flex-col gap-1">
            {notReady.map((text) => (
              <li key={text}>{text}</li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
