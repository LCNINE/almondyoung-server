'use client';

import { useEffect, useState } from 'react';
import { isAxiosError } from 'axios';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { almondTemplatesClient } from '@/lib/api/domains/products/almond-templates.client';
import {
  useLinkAlmondTemplateProduct,
  usePreviewAlmondTemplateImage,
  usePublishPrintProduct,
  useRepublishPrintProduct,
} from '@/lib/services/products';
import type { AdminAlmondTemplateDto } from '@/lib/types/dto/products';
import type { PrintKind } from '@/lib/types/dto/print-catalog';
import { cn } from '@/lib/utils/ui';
import { almondTemplateKindLabel } from '../lib/almond-template-rules';
import {
  clearDraft,
  loadDraft,
  priceFor,
  saveDraft,
  type DiscountPct,
  type PickedAxes,
  type PublishDraft,
} from './publish-model';
import { StepConfirm } from './step-confirm';
import { StepOptions, TimesPicker } from './step-options';
import { StepProduct } from './step-product';
import { usePublishCombos } from './use-publish-combos';

interface PublishDialogProps {
  template: AdminAlmondTemplateDto;
  kind: PrintKind;
  // 있으면 이미 게시한 이 상품에 새 버전을 만든다(이름·설명·대표 이미지는 상품 그대로)
  republishMasterId?: string;
  onClose: () => void;
}

const STEPS = ['① 상품', '② 옵션·가격', '③ 확인'] as const;
const EMPTY_PICK: PickedAxes = { papers: [], colors: [], qtys: [] };

function serverMessage(error: unknown): string | null {
  if (!isAxiosError(error)) return null;

  const data: unknown = error.response?.data;
  const raw = typeof data === 'object' && data !== null && 'message' in data ? data.message : undefined;
  const message = Array.isArray(raw) ? raw.join(', ') : raw;

  return typeof message === 'string' ? message : null;
}

function initialDraft(template: AdminAlmondTemplateDto): PublishDraft {
  return (
    loadDraft(template.id) ?? {
      step: 1,
      name: template.title,
      description: [template.industry, template.purpose].filter(Boolean).join(' · '),
      picked: EMPTY_PICK,
      times: 2.5,
      discountPct: 0,
      edited: {},
      off: [],
    }
  );
}

export function PublishDialog({ template, kind, republishMasterId, onClose }: PublishDialogProps) {
  const [draft, setDraft] = useState<PublishDraft>(() => initialDraft(template));
  const [publishing, setPublishing] = useState(false);

  const preview = usePreviewAlmondTemplateImage();
  const publish = usePublishPrintProduct();
  const republish = useRepublishPrintProduct();
  const link = useLinkAlmondTemplateProduct();

  const thumbnailUrl = almondTemplatesClient.thumbnailUrl(template.id, template.updatedAt);
  const { step, picked, times, discountPct } = draft;
  const masterId = republishMasterId ? null : (draft.pendingMasterId ?? null);
  const update = (patch: Partial<PublishDraft>) => setDraft((prev) => ({ ...prev, ...patch }));

  useEffect(() => saveDraft(template.id, draft), [template.id, draft]);

  // 옵션 단계부터 견적하고, 상품을 이미 만들었으면 연결만 남아 부르지 않는다
  const { width, height, optionsQuery, options, rows, problems, pending, selling, axes, awkLabels, toggleAxis, retryFailed } =
    usePublishCombos({
      template,
      kind,
      input: draft,
      quoting: step >= 2 && !masterId,
      basePrice: (cost) => priceFor(cost, times),
      onInitialPick: (initial) =>
        setDraft((prev) => (prev.picked.papers.length > 0 ? prev : { ...prev, picked: initial })),
    });
  const canPublish = !!options && problems.length === 0 && pending === 0 && draft.name.trim().length > 0;

  const finish = async (id: string) => {
    try {
      await link.mutateAsync({ id: template.id, productId: id });
      clearDraft(template.id);
      toast.success('게시했어요. 상품과 자동 발주 연결까지 만들었어요.');
      onClose();
    } catch (error) {
      toast.error(serverMessage(error) ?? '상품은 만들었는데 템플릿에 연결하지 못했어요.');
    }
  };

  const handlePublish = async () => {
    if (!canPublish) return;

    setPublishing(true);
    try {
      const { fileId } = await preview.mutateAsync(template.id);
      if (republishMasterId) {
        await republish.mutateAsync({
          masterId: republishMasterId,
          templateId: template.id,
          kind,
          width,
          height,
          name: draft.name.trim(),
          description: draft.description.trim(),
          thumbnailFileId: fileId,
          combos: rows.filter((r) => r.on).map((r) => r.combo),
        });
        clearDraft(template.id);
        toast.success('같은 상품에 새 버전으로 다시 게시했어요.');
        onClose();

        return;
      }

      const result = await publish.mutateAsync({
        templateId: template.id,
        kind,
        width,
        height,
        name: draft.name.trim(),
        description: draft.description.trim(),
        thumbnailFileId: fileId,
        combos: rows.filter((r) => r.on).map((r) => r.combo),
      });
      update({ pendingMasterId: result.masterId });
      await finish(result.masterId);
    } catch (error) {
      toast.error(serverMessage(error) ?? '게시하지 못했어요. 잠시 뒤 다시 시도해 주세요.');
    } finally {
      setPublishing(false);
    }
  };

  const handleRetryFinish = async () => {
    if (!masterId) return;

    setPublishing(true);
    await finish(masterId);
    setPublishing(false);
  };

  const nextDisabled = step === 1 ? !options || !options.bleedMatches || draft.name.trim().length === 0 : false;

  return (
    <Dialog open onOpenChange={(open) => !open && !publishing && onClose()}>
      <DialogContent className="flex max-h-[calc(100vh-48px)] flex-col gap-0 p-0 sm:max-w-[760px]">
        <DialogHeader className="px-6 pt-5">
          <DialogTitle>{republishMasterId ? '새 버전으로 다시 게시하기' : '템플릿 게시하기'}</DialogTitle>
          <DialogDescription className="sr-only">{template.title}</DialogDescription>
          <div className="mt-3 flex gap-2">
            {STEPS.map((label, i) => (
              <div
                key={label}
                className={cn(
                  'flex-1 border-b-[3px] pb-2.5 text-[13px] font-medium',
                  i + 1 === step ? 'border-foreground' : i + 1 < step ? 'border-muted-foreground/60' : 'text-muted-foreground border-border'
                )}
              >
                {label}
              </div>
            ))}
          </div>
        </DialogHeader>

        <div className="flex-1 overflow-y-auto px-6 py-5">
          {masterId && (
            <p className="text-[14px]">상품은 이미 만들었어요. 아래 버튼으로 템플릿 연결을 마무리해 주세요.</p>
          )}
          {!masterId && step === 1 && (
            <StepProduct
              thumbnailUrl={thumbnailUrl}
              kindLabel={almondTemplateKindLabel(template.kind)}
              width={width}
              height={height}
              name={draft.name}
              description={draft.description}
              options={options}
              optionsLoading={optionsQuery.isLoading}
              optionsError={optionsQuery.isError}
              onNameChange={(name) => update({ name })}
              onDescriptionChange={(description) => update({ description })}
              onRetryOptions={() => void optionsQuery.refetch()}
            />
          )}
          {!masterId && step === 2 && axes && (
            <StepOptions
              axes={axes}
              picked={picked}
              onToggleAxis={(axis, value) => {
                const next = toggleAxis(axis, value);
                if (next) update({ picked: next });
              }}
              requiredAwkLabels={awkLabels}
              pricing={<TimesPicker times={times} onTimes={(t) => update({ times: t })} rows={rows} />}
              discountPct={discountPct}
              onDiscount={(pct: DiscountPct) => update({ discountPct: pct })}
              rows={rows}
              onToggleRow={(key, on) =>
                update({ off: on ? draft.off.filter((k) => k !== key) : [...draft.off.filter((k) => k !== key), key] })
              }
              onPriceChange={(key, price) => update({ edited: { ...draft.edited, [key]: price } })}
              onRetryFailed={retryFailed}
            />
          )}
          {!masterId && step === 3 && (
            <StepConfirm
              thumbnailUrl={thumbnailUrl}
              name={draft.name}
              selling={selling}
              discountPct={discountPct}
              problems={problems}
              pending={pending}
            />
          )}
        </div>

        <div className="flex items-center justify-between gap-3 border-t px-6 py-3.5">
          <span className="text-muted-foreground text-[13px]">
            {masterId
              ? '상품은 만들었어요. 템플릿 연결만 다시 하면 돼요.'
              : step === 3
                ? republishMasterId
                  ? '같은 상품에 새 버전을 만들어 공개해요. 이름·설명·대표 이미지는 지금 상품 그대로예요.'
                  : '게시하면 상품 생성, 판매가, 자동 발주 연결, 공개가 한 번에 끝나요.'
                : '닫아도 입력은 임시 저장돼요.'}
          </span>
          <div className="flex gap-2">
            {step > 1 && !masterId && (
              <Button variant="outline" disabled={publishing} onClick={() => update({ step: step === 3 ? 2 : 1 })}>
                이전
              </Button>
            )}
            {masterId ? (
              <Button disabled={publishing} onClick={() => void handleRetryFinish()}>
                게시 마무리 다시 시도
              </Button>
            ) : step === 3 ? (
              <Button disabled={!canPublish || publishing} onClick={() => void handlePublish()}>
                {publishing ? '게시하는 중…' : '게시하기'}
              </Button>
            ) : (
              <Button disabled={nextDisabled} onClick={() => update({ step: step === 1 ? 2 : 3 })}>
                다음
              </Button>
            )}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
