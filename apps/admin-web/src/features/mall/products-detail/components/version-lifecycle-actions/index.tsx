'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { AlertTriangle, Rocket, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { Container } from '@/components/admin-ui-experimental/common/container';
import { Header } from '@/components/admin-ui-experimental/common/header';
import { usePermissionCheck } from '@/hooks/use-permission';
import {
  useDeleteDraftProductVersion,
  usePublishProductVersion,
} from '@/lib/services/products/mutations';
import { useVersionPricingRules } from '@/lib/services/products/queries';
import { ShellLink } from '@/components/layout/tenant-shell/shell-link';
import { useProductDetailSuspense } from '@/lib/services/products/use-product-detail';
import { BulkSessionNotice } from './bulk-session-notice';
import {
  formatVersionLifecycleError,
  getPublishGapLabel,
  getPublishGaps,
  isPublishBlocked,
  getVersionLifecycleActions,
  getVersionLifecycleDeleteSuccessHref,
  type VersionLifecycleError,
} from './version-lifecycle-actions-model';
import {
  countVariantsWithoutBasePrice,
  toPriceTargets,
} from '@/features/mall/pricing-detail/pricing-detail-model';

type Props = {
  masterId: string;
  versionId: string;
};

export function VersionLifecycleActions({ masterId, versionId }: Props) {
  const router = useRouter();
  const { data } = useProductDetailSuspense(masterId, versionId);
  const actions = getVersionLifecycleActions(data);
  const bulkSessionId = data.bulkSessionId;
  const publish = usePublishProductVersion();
  const deleteDraft = useDeleteDraftProductVersion();
  const [error, setError] = useState<VersionLifecycleError | null>(null);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [gapsOpen, setGapsOpen] = useState(false);
  const { canRun } = usePermissionCheck();
  const showPublish = actions.canPublish && canRun(usePublishProductVersion);
  const showDeleteDraft =
    actions.canDeleteDraft && canRun(useDeleteDraftProductVersion);
  const pricingRules = useVersionPricingRules(showPublish ? (data.versionId ?? '') : '');
  const publishGaps = getPublishGaps({
    status: data.status,
    basePriceRuleCount: pricingRules.isSuccess
      ? pricingRules.data.basePriceRules.length
      : null,
    unpricedVariantCount:
      data.status === 'draft' && pricingRules.isSuccess
        ? countVariantsWithoutBasePrice(pricingRules.data.basePriceRules, toPriceTargets(data.variantsInline ?? []))
        : 0,
    images: data.images,
  });
  const publishBlocked = isPublishBlocked(data.status, publishGaps);

  if (!showPublish && !showDeleteDraft && !bulkSessionId) {
    return null;
  }

  const isBusy = publish.isPending || deleteDraft.isPending;

  const requestPublish = () => {
    if (publishGaps.length > 0) setGapsOpen(true);
    else handlePublish();
  };

  const handlePublish = () => {
    if (!data.versionId || publish.isPending) return;
    setGapsOpen(false);
    setError(null);
    publish.mutate(
      { masterId, versionId: data.versionId },
      {
        onSuccess: () => {
          toast.success('version이 active로 발행되었습니다.');
          router.push(`/mall/products-list/${masterId}`);
          router.refresh();
        },
        onError: (publishError) => {
          setError(formatVersionLifecycleError(publishError));
        },
      }
    );
  };

  const handleDeleteDraft = () => {
    if (!data.versionId || deleteDraft.isPending) return;
    setError(null);
    deleteDraft.mutate(
      { masterId, versionId: data.versionId },
      {
        onSuccess: () => {
          setDeleteOpen(false);
          toast.success('draft version이 삭제되었습니다.');
          router.push(getVersionLifecycleDeleteSuccessHref());
          router.refresh();
        },
        onError: (deleteError) => {
          setDeleteOpen(false);
          setError(formatVersionLifecycleError(deleteError));
        },
      }
    );
  };

  return (
    <Container className="bg-background">
      <Header title="상품 등록" />

      <div className="flex flex-col gap-4 px-6 pb-6">
        {bulkSessionId && <BulkSessionNotice bulkSessionId={bulkSessionId} />}

        {error && (
          <Alert variant="destructive">
            <AlertTriangle />
            <AlertTitle>{error.title}</AlertTitle>
            {error.details.length > 0 && (
              <AlertDescription>
                <ul className="flex list-disc flex-col gap-1 pl-4">
                  {error.details.map((detail) => (
                    <li key={detail}>{detail}</li>
                  ))}
                </ul>
              </AlertDescription>
            )}
          </Alert>
        )}

        <div className="flex flex-wrap items-center gap-2">
          {showPublish && (
            <AlertDialog open={gapsOpen} onOpenChange={setGapsOpen}>
              <Button
                onClick={requestPublish}
                disabled={isBusy || pricingRules.isLoading}
              >
                {publish.isPending ? (
                  <Spinner size="sm" data-icon="inline-start" />
                ) : (
                  <Rocket data-icon="inline-start" />
                )}
                Version 발행
              </Button>
              <AlertDialogContent>
                <AlertDialogHeader>
                  <AlertDialogTitle>
                    {publishBlocked ? '아직 발행할 수 없어요' : '빠진 것이 있습니다. 그래도 발행할까요?'}
                  </AlertDialogTitle>
                  <AlertDialogDescription asChild>
                    <div className="flex flex-col gap-2">
                      <ul className="flex list-disc flex-col gap-1 pl-4">
                        {publishGaps.map((gap) => (
                          <li key={gap}>{getPublishGapLabel(gap, data.status)}</li>
                        ))}
                      </ul>
                      {publishGaps.some((gap) => gap !== 'image') && data.versionId && (
                        <ShellLink
                          href={`/mall/pricing/${masterId}?versionId=${data.versionId}`}
                          className="underline"
                        >
                          가격 관리에서 판매가 정하기
                        </ShellLink>
                      )}
                    </div>
                  </AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter>
                  <AlertDialogCancel disabled={publish.isPending}>
                    {publishBlocked ? '닫기' : '취소'}
                  </AlertDialogCancel>
                  {!publishBlocked && (
                    <AlertDialogAction
                      disabled={publish.isPending}
                      onClick={(event) => {
                        event.preventDefault();
                        handlePublish();
                      }}
                    >
                      {publish.isPending && <Spinner size="sm" />}
                      그래도 발행
                    </AlertDialogAction>
                  )}
                </AlertDialogFooter>
              </AlertDialogContent>
            </AlertDialog>
          )}

          {showDeleteDraft && (
            <AlertDialog open={deleteOpen} onOpenChange={setDeleteOpen}>
              <Button
                type="button"
                variant="destructive"
                disabled={isBusy}
                onClick={() => setDeleteOpen(true)}
              >
                {deleteDraft.isPending ? (
                  <Spinner size="sm" data-icon="inline-start" />
                ) : (
                  <Trash2 data-icon="inline-start" />
                )}
                Draft 삭제
              </Button>
              <AlertDialogContent>
                <AlertDialogHeader>
                  <AlertDialogTitle>Draft version 삭제</AlertDialogTitle>
                  <AlertDialogDescription>
                    이 draft version과 draft에만 연결된 데이터가 삭제됩니다.
                    삭제 후에는 상품 목록 화면으로 이동합니다.
                  </AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter>
                  <AlertDialogCancel disabled={deleteDraft.isPending}>
                    취소
                  </AlertDialogCancel>
                  <AlertDialogAction
                    className="bg-destructive text-white hover:bg-destructive/90"
                    disabled={deleteDraft.isPending}
                    onClick={(event) => {
                      event.preventDefault();
                      handleDeleteDraft();
                    }}
                  >
                    {deleteDraft.isPending && <Spinner size="sm" />}
                    삭제
                  </AlertDialogAction>
                </AlertDialogFooter>
              </AlertDialogContent>
            </AlertDialog>
          )}
        </div>
      </div>
    </Container>
  );
}
