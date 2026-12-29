'use client';

import { RefObject, Suspense, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ChevronDown, ChevronUp, Pencil, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { CardErrorBoundary } from '@/components/admin-ui-experimental/common/card-error-boundary';
import { Container } from '@/components/admin-ui-experimental/common/container';
import { Header } from '@/components/admin-ui-experimental/common/header';
import { Button } from '@/components/ui/button';
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '@/components/ui/collapsible';
import { Spinner } from '@/components/ui/spinner';
import { useInViewport } from '@/lib/hooks/use-in-viewport';
import { usePermissionCheck } from '@/hooks/use-permission';
import { useUpdateMasterVersion } from '@/lib/services/products/mutations';
import type { DescriptionLayout } from '@/lib/services/products/products-detail.types';
import { useProductDetailSuspense } from '@/lib/services/products/use-product-detail';
import { LeaveDialog } from '../../../product-editor/components/leave-dialog';
import { useLeaveGuard } from '../../../product-editor/lib/use-leave-guard';
import type { ReportWork, WorkState } from '../../../use-report-work';
import {
  ProductDescriptionFocusEditor,
  type SearchKeywords,
} from './product-description-focus-editor';
import { ProductDescriptionMarkdown } from './product-description-markdown';
import { ProductDescriptionPreview } from './product-description-preview';
import { shouldShowFloatingCollapse } from './product-description-floating-collapse';
import {
  type ProductInfoDraft,
  toProductInfoDraft,
  toProductInfoSaveDto,
} from './product-info-fill';

type Props = { masterId: string; versionId: string | null };

type DescriptionCardProps = {
  name: string;
  description: string | null;
  descriptionHtml: string | null;
  layout: DescriptionLayout;
  initialInfo: ProductInfoDraft;
  primaryImageFileId: string | null;
  isDraft: boolean;
  blockedReason: string | null;
  pending: boolean;
  /** 접기 시 스크롤을 되돌릴 섹션 카드 ref */
  sectionRef: RefObject<HTMLDivElement | null>;
  onSave: (
    value: string,
    info: ProductInfoDraft,
    layout: DescriptionLayout
  ) => void;
  onClearLegacy: () => void;
  onWorkChange?: ReportWork;
  searchKeywords?: SearchKeywords;
};

function LegacyHtmlPreview({
  html,
  canClear,
  onClear,
  pending,
}: {
  html: string;
  canClear: boolean;
  onClear: () => void;
  pending: boolean;
}) {
  return (
    <div>
      <div className="flex items-center justify-between gap-2 mb-2">
        <div className="text-xs font-medium text-muted-foreground">
          레거시 HTML 미리보기
        </div>
        {canClear ? (
          <Button
            size="sm"
            variant="outline"
            disabled={pending}
            onClick={onClear}
          >
            <Trash2 data-icon="inline-start" />
            {pending ? '삭제 중...' : '레거시 HTML 비우기'}
          </Button>
        ) : null}
      </div>
      <div
        className="p-3 prose-sm prose border rounded-md max-w-none bg-muted/20"
        dangerouslySetInnerHTML={{ __html: html }}
      />
    </div>
  );
}

export function ProductDescriptionCard({
  name,
  description,
  descriptionHtml,
  layout,
  initialInfo,
  primaryImageFileId,
  isDraft,
  blockedReason,
  pending,
  sectionRef,
  onSave,
  onClearLegacy,
  onWorkChange,
  searchKeywords,
}: DescriptionCardProps) {
  const contentRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLDivElement>(null);
  const [overlayOpen, setOverlayOpen] = useState(false);
  const canWrite = blockedReason === null;
  const hasContent =
    (description ?? '').trim().length > 0 || Boolean(descriptionHtml);
  const [open, setOpen] = useState(!hasContent);

  // 펼쳐진 본문은 화면에 있는데 하단 실제 접기 버튼은 화면 밖일 때만 floating 버튼을 띄운다.
  const contentVisible = useInViewport(contentRef, { enabled: open });
  const triggerFullyVisible = useInViewport(triggerRef, { threshold: 1 });
  const showFloatingCollapse = shouldShowFloatingCollapse({
    open,
    contentVisible,
    triggerFullyVisible,
  });

  // createPortal 은 클라이언트에서만 — SSR 가드
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);

  const handleFloatingCollapse = () => {
    setOpen(false);
    sectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  // 카드는 항상 '저장된' 값을 읽기전용으로 보여준다.
  const previewValue = description ?? '';

  return (
    <Collapsible open={open} onOpenChange={setOpen} className="p-4">
      {isDraft && canWrite ? (
        <div className="flex justify-end mb-3">
          <Button
            size="sm"
            variant="outline"
            onClick={() => setOverlayOpen(true)}
          >
            <Pencil data-icon="inline-start" />
            편집
          </Button>
        </div>
      ) : null}

      <CollapsibleContent
        ref={contentRef}
        className="flex flex-col gap-4 data-[state=closed]:hidden"
      >
        {!isDraft ? (
          <div className="px-3 py-2 text-sm border rounded-md bg-muted/20 text-muted-foreground">
            상품 상세설명은 draft version에서만 수정할 수 있습니다.
          </div>
        ) : null}

        {previewValue.trim().length > 0 ? (
          <ProductDescriptionPreview
            value={previewValue}
            layout={layout}
            primaryImageFileId={primaryImageFileId}
            info={initialInfo}
          />
        ) : (
          <div className="px-3 py-6 text-sm text-center border border-dashed rounded-md text-muted-foreground">
            Markdown 상세설명이 비어 있습니다.
          </div>
        )}

        {!description && descriptionHtml ? (
          <LegacyHtmlPreview
            html={descriptionHtml}
            canClear={isDraft && canWrite}
            onClear={onClearLegacy}
            pending={pending}
          />
        ) : null}
      </CollapsibleContent>

      {!open && hasContent ? (
        // 상품 상세 설명 접힌 상태 미리보기
        <div className="relative overflow-hidden max-h-48">
          {previewValue.trim().length > 0 ? (
            <ProductDescriptionMarkdown value={previewValue} />
          ) : descriptionHtml ? (
            <div
              className="prose-sm prose max-w-none"
              dangerouslySetInnerHTML={{ __html: descriptionHtml }}
            />
          ) : null}
          <div className="absolute inset-x-0 bottom-0 h-16 pointer-events-none bg-gradient-to-t from-background to-transparent" />
        </div>
      ) : null}

      <div ref={triggerRef} className="mt-4">
        <CollapsibleTrigger asChild>
          <Button variant="outline" className="justify-center w-full gap-1">
            {open ? '상품설명 접기' : '상품설명 더보기'}
            <ChevronDown
              className="transition-transform duration-200 size-4"
              style={{ transform: open ? 'rotate(180deg)' : undefined }}
            />
          </Button>
        </CollapsibleTrigger>
      </div>

      {mounted && showFloatingCollapse
        ? createPortal(
            <div className="fixed z-40 -translate-x-1/2 duration-200 bottom-6 left-1/2 animate-in fade-in slide-in-from-bottom-4">
              <Button
                variant="outline"
                onClick={handleFloatingCollapse}
                className="gap-1 shadow-lg"
              >
                <ChevronUp className="size-4" />
                상품설명 접기
              </Button>
            </div>,
            document.body
          )
        : null}

      {isDraft && (canWrite || overlayOpen) ? (
        <ProductDescriptionFocusEditor
          blockedReason={blockedReason}
          open={overlayOpen}
          onOpenChange={setOverlayOpen}
          initialValue={description ?? ''}
          initialInfo={initialInfo}
          initialLayout={layout}
          primaryImageFileId={primaryImageFileId}
          productName={name}
          onSave={onSave}
          pending={pending}
          onWorkChange={onWorkChange}
          searchKeywords={searchKeywords}
        />
      ) : null}
    </Collapsible>
  );
}

function ProductDetailDescriptionContent({
  masterId,
  versionId,
  sectionRef,
}: Props & Pick<DescriptionCardProps, 'sectionRef'>) {
  const { data } = useProductDetailSuspense(masterId, versionId);
  const updateVersion = useUpdateMasterVersion();
  const isDraft =
    data.source === 'version' &&
    data.status === 'draft' &&
    Boolean(data.versionId);
  const { blockedReason } = usePermissionCheck();
  const [work, setWork] = useState<WorkState>('settled');
  const guard = useLeaveGuard(work !== 'settled', '/mall/products-list');

  const handleSave = (
    value: string,
    info: ProductInfoDraft,
    descriptionLayout: DescriptionLayout
  ) => {
    if (!data.versionId) {
      return;
    }

    updateVersion.mutate(
      {
        masterId,
        versionId: data.versionId,
        dto: {
          description: value.trim().length > 0 ? value : null,
          descriptionLayout,
          ...toProductInfoSaveDto(info),
        },
      },
      {
        onSuccess: () => toast.success('상세설명과 상품정보를 저장했습니다.'),
        onError: (err) =>
          toast.error(
            err instanceof Error
              ? err.message
              : '상품 상세설명 저장에 실패했습니다.'
          ),
      }
    );
  };

  const handleClearLegacy = () => {
    if (!data.versionId) {
      return;
    }

    updateVersion.mutate(
      {
        masterId,
        versionId: data.versionId,
        dto: { descriptionHtml: null },
      },
      {
        onSuccess: () => toast.success('레거시 HTML을 비웠습니다.'),
        onError: (err) =>
          toast.error(
            err instanceof Error
              ? err.message
              : '레거시 HTML 삭제에 실패했습니다.'
          ),
      }
    );
  };

  return (
    <>
      <ProductDescriptionCard
        name={data.name}
        description={data.description}
        descriptionHtml={data.descriptionHtml}
        layout={data.descriptionLayout}
        initialInfo={toProductInfoDraft(data.brand, data.productInfo)}
        primaryImageFileId={
          data.images.find((image) => image.isPrimary)?.fileId ?? null
        }
        isDraft={isDraft}
        blockedReason={blockedReason(useUpdateMasterVersion)}
        pending={updateVersion.isPending}
        sectionRef={sectionRef}
        onSave={handleSave}
        onClearLegacy={handleClearLegacy}
        onWorkChange={setWork}
      />
      <LeaveDialog guard={guard} />
    </>
  );
}

export function ProductDetailDescription({ masterId, versionId }: Props) {
  const sectionRef = useRef<HTMLDivElement>(null);
  return (
    <Container ref={sectionRef} className="scroll-mt-4">
      <Header title="상품 상세설명" />
      <CardErrorBoundary>
        <Suspense
          fallback={
            <div className="flex justify-center p-4">
              <Spinner />
            </div>
          }
        >
          <ProductDetailDescriptionContent
            masterId={masterId}
            versionId={versionId}
            sectionRef={sectionRef}
          />
        </Suspense>
      </CardErrorBoundary>
    </Container>
  );
}
