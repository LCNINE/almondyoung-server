'use client';

import { useRouter, useSearchParams } from 'next/navigation';
import { useCallback, useMemo, useState } from 'react';
import Link from 'next/link';
import { ArrowLeft } from 'lucide-react';
import { Container } from '@/components/admin-ui-experimental/common/container/container';
import { Header } from '@/components/admin-ui-experimental/common/header/header';
import { PermissionReadOnly } from '@/components/auth/permission-read-only';
import { usePermissionCheck } from '@/hooks/use-permission';
import {
  useMaster,
  useMasterVersions,
  useVariantsByMaster,
  useVersionDetail,
  useVersionPricingRules,
  useVersionQuantityDiscount,
} from '@/lib/services/products/queries';
import {
  useReplaceVersionPricingRules,
  useDeleteVersionPricingRules,
  useCreateMasterDraftVersion,
  useSaveQuantityDiscount,
} from '@/lib/services/products/mutations';
import { VersionSelector } from '../components/version-selector';
import { CreateDraftDialog } from '../components/create-draft-dialog';
import { RulesEditor } from '../components/rules-editor';
import { Calculator } from '../components/calculator';
import { PriceSetTable } from '../components/price-set-table';
import { QuantityDiscountPanel, type PreviewVariant } from '../components/quantity-discount-panel';
import { useVariantPriceSets } from '../use-variant-price-sets';
import {
  combinationOf,
  serverViolations,
  type UpsertQuantityDiscountDto,
} from '@/lib/pricing/quantity-discount';
import type { ReplacePricingRulesDto } from '@/lib/types/dto/products';
import { toast } from 'sonner';
import {
  saveErrorMessage,
  selectPricingVariants,
  violationsForVersion,
  type RejectedQuantityDiscountSave,
  toPricingVariantsFromMaster,
  toPricingVariantsFromVersion,
  toPriceTargets,
} from '../pricing-detail-model';

interface Props {
  masterId: string;
}

export default function PricingDetailTemplate({ masterId }: Props) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const [createDraftOpen, setCreateDraftOpen] = useState(false);

  const { data: master } = useMaster(masterId);
  const { data: versionsTree = [] } = useMasterVersions(masterId);
  const { data: variantsRes, isLoading: masterVariantsLoading } = useVariantsByMaster({
    masterId,
    page: 1,
    limit: 100,
  });

  const flatVersions = useMemo(() => flattenVersions(versionsTree), [versionsTree]);
  const activeVersion = flatVersions.find((v) => v.status === 'active') ?? null;

  const paramVersionId = searchParams.get('versionId');
  const selectedVersionId = paramVersionId ?? activeVersion?.id ?? null;

  const selectedVersion = flatVersions.find((v) => v.id === selectedVersionId) ?? null;
  const isReadonly = selectedVersion?.status !== 'draft';
  const {
    data: selectedVersionDetail,
    isLoading: versionDetailLoading,
    isError: versionDetailFailed,
  } = useVersionDetail(masterId, selectedVersionId);
  const masterPricingVariants = useMemo(
    () => toPricingVariantsFromMaster(variantsRes?.data ?? []),
    [variantsRes?.data]
  );
  const versionPricingVariants = useMemo(
    () => toPricingVariantsFromVersion(selectedVersionDetail?.variants ?? []),
    [selectedVersionDetail?.variants]
  );
  const variants = useMemo(
    () =>
      selectPricingVariants({
        selectedVersionId,
        masterVariants: masterPricingVariants,
        versionVariants: versionPricingVariants,
      }),
    [masterPricingVariants, selectedVersionId, versionPricingVariants]
  );
  const priceTargets = useMemo(() => {
    if (selectedVersionDetail) {
      return toPriceTargets(selectedVersionDetail.variants ?? []);
    }

    return versionDetailFailed ? 'error' : 'loading';
  }, [selectedVersionDetail, versionDetailFailed]);
  const variantsLoading = selectedVersionId ? versionDetailLoading : masterVariantsLoading;

  const setVersionId = useCallback(
    (id: string) => {
      const params = new URLSearchParams(searchParams.toString());
      params.set('versionId', id);
      router.replace(`?${params.toString()}`);
    },
    [router, searchParams],
  );

  const { data: rules, isLoading: rulesLoading } = useVersionPricingRules(
    selectedVersionId ?? '',
  );

  const { data: quantityDiscount, isLoading: quantityDiscountLoading } = useVersionQuantityDiscount(
    masterId,
    selectedVersionId ?? '',
  );
  const priceSets = useVariantPriceSets(variants, selectedVersionId, masterId);
  const combinationByVariant = useMemo(
    () =>
      new Map(
        (selectedVersionDetail?.variants ?? []).map((v) => [
          v.id,
          combinationOf((v.optionValues ?? []).map((o) => o.id)),
        ]),
      ),
    [selectedVersionDetail?.variants],
  );
  const previewVariants = useMemo<PreviewVariant[]>(
    () =>
      variants.flatMap((v, i) => {
        const data = priceSets[i]?.data;
        return data
          ? [
              {
                variantId: v.id,
                name: v.name,
                basePrice: data.basePrice,
                membershipPrice: data.membershipPrice,
                combination: combinationByVariant.get(v.id) ?? '',
              },
            ]
          : [];
      }),
    [variants, priceSets, combinationByVariant],
  );
  const saveQuantityDiscount = useSaveQuantityDiscount();
  const [rejectedQuantityDiscount, setRejectedQuantityDiscount] = useState<RejectedQuantityDiscountSave | null>(null);

  const replaceRules = useReplaceVersionPricingRules();
  const deleteRules = useDeleteVersionPricingRules();
  const createDraft = useCreateMasterDraftVersion();
  // 가격 룰 저장은 상품 수정과 다른 권한이다.
  const { canRun } = usePermissionCheck();
  const canSaveRules = canRun(useReplaceVersionPricingRules);

  const handleSave = (dto: ReplacePricingRulesDto) => {
    if (!selectedVersionId) return;
    replaceRules.mutate(
      { masterId, versionId: selectedVersionId, dto },
      {
        onSuccess: () => toast.success('가격 룰이 저장되었습니다.'),
        onError: (e: unknown) => toast.error(saveErrorMessage(e)),
      },
    );
  };

  const handleSaveQuantityDiscount = (dto: UpsertQuantityDiscountDto) => {
    if (!selectedVersionId) return;
    const versionId = selectedVersionId;
    setRejectedQuantityDiscount(null);
    saveQuantityDiscount.mutate(
      { masterId, versionId: selectedVersionId, dto },
      {
        onSuccess: () =>
          toast.success(
            dto.tiers.length === 0 && dto.variantOverrides.length === 0
              ? '수량 할인 구간표를 지웠습니다.'
              : '수량 할인을 저장했습니다. 버전을 발행하면 쇼핑몰에 반영됩니다.',
          ),
        onError: (e: unknown) => {
          const violations = serverViolations(e);
          setRejectedQuantityDiscount({ versionId, violations });
          toast.error(
            violations.length > 0 ? '구간표에 맞지 않는 값이 있습니다. 표시된 행을 고쳐 주세요.' : saveErrorMessage(e),
          );
        },
      },
    );
  };

  const handleDelete = () => {
    if (!selectedVersionId) return;
    deleteRules.mutate(
      { masterId, versionId: selectedVersionId },
      {
        onSuccess: () => toast.success('가격 룰이 삭제되었습니다.'),
        onError: () => toast.error('삭제에 실패했습니다.'),
      },
    );
  };

  const handleCreateDraft = (copyMappings: boolean) => {
    createDraft.mutate(
      { masterId, dto: { copyMappings } },
      {
        onSuccess: (newVersion) => {
          setCreateDraftOpen(false);
          toast.success('새 draft 버전이 생성되었습니다.');
          setVersionId(newVersion.id);
        },
        onError: (e: any) => {
          toast.error(e?.response?.data?.message ?? 'draft 생성에 실패했습니다.');
        },
      },
    );
  };

  const backHref = selectedVersionId
    ? `/mall/products-list/${masterId}?versionId=${selectedVersionId}`
    : `/mall/products-list/${masterId}`;

  return (
    <div className="flex flex-col gap-y-2">
      <div className="flex items-center gap-2 text-sm text-gray-500">
        <Link
          href={backHref}
          className="flex items-center gap-1 hover:text-gray-700"
        >
          <ArrowLeft className="h-4 w-4" />
          {master?.name ?? '상품 상세'}
        </Link>
        <span>/</span>
        <span className="text-gray-900">가격 관리</span>
      </div>
      <Container>
        <Header
          title={master?.name ?? '가격 관리'}
          subtitle={`마스터 상품의 버전별 가격 룰을 관리합니다. draft 버전만 편집 가능합니다.`}
        />

        <div className="px-4 pb-4 pt-2">
          <VersionSelector
            versions={versionsTree}
            selectedVersionId={selectedVersionId}
            onSelect={setVersionId}
            onCreateDraft={
              canRun(useCreateMasterDraftVersion)
                ? () => setCreateDraftOpen(true)
                : undefined
            }
          />
        </div>
      </Container>

      {!selectedVersionId ? (
        <Container>
          <div className="flex flex-col items-center gap-3 py-12">
            <p className="text-sm text-muted-foreground">버전이 없습니다.</p>
            <p className="text-xs text-muted-foreground">
              먼저 상품 버전을 생성한 후 가격 룰을 설정하세요.
            </p>
          </div>
        </Container>
      ) : (
        <>
          <Container>
            {rulesLoading ? (
              <p className="p-6 text-center text-sm text-muted-foreground">룰 로딩 중...</p>
            ) : (
              <PermissionReadOnly run={useReplaceVersionPricingRules}>
                <RulesEditor
                  rules={rules}
                  readonly={isReadonly}
                  canSave={canSaveRules}
                  isSaving={replaceRules.isPending}
                  isDeleting={deleteRules.isPending}
                  optionGroups={selectedVersionDetail?.optionGroups ?? []}
                  variantOptions={variants}
                  priceTargets={priceTargets}
                  onSave={handleSave}
                  onDelete={
                    canRun(useDeleteVersionPricingRules) ? handleDelete : undefined
                  }
                />
              </PermissionReadOnly>
            )}
          </Container>

          <Container>
            {quantityDiscountLoading ? (
              <p className="p-6 text-center text-sm text-muted-foreground">수량 할인 로딩 중...</p>
            ) : (
              <PermissionReadOnly run={useSaveQuantityDiscount}>
                <QuantityDiscountPanel
                  key={selectedVersionId}
                  saved={quantityDiscount}
                  variants={previewVariants}
                  maxQuantity={selectedVersionDetail?.maxQuantity ?? null}
                  readonly={isReadonly}
                  canSave={canRun(useSaveQuantityDiscount)}
                  isSaving={saveQuantityDiscount.isPending}
                  serverViolations={violationsForVersion(rejectedQuantityDiscount, selectedVersionId)}
                  onSave={handleSaveQuantityDiscount}
                />
              </PermissionReadOnly>
            )}
          </Container>

          <div className="grid grid-cols-1 gap-y-2 lg:grid-cols-2 lg:gap-x-2 lg:gap-y-0">
            <Container>
              <Header title="가격 시뮬레이션" />
              {variantsLoading ? (
                <p className="p-6 text-center text-sm text-muted-foreground">품목 로딩 중...</p>
              ) : (
                <Calculator
                  variants={variants}
                  versionId={selectedVersionId}
                  masterId={masterId}
                />
              )}
            </Container>
            <Container>
              <Header title="옵션별 가격 현황" />
              {variantsLoading ? (
                <p className="p-6 text-center text-sm text-muted-foreground">품목 로딩 중...</p>
              ) : (
                <PriceSetTable
                  variants={variants}
                  versionId={selectedVersionId}
                  masterId={masterId}
                />
              )}
            </Container>
          </div>
        </>
      )}

      <CreateDraftDialog
        open={createDraftOpen}
        onOpenChange={setCreateDraftOpen}
        onConfirm={handleCreateDraft}
        isPending={createDraft.isPending}
      />
    </div>
  );
}

function flattenVersions(
  versions: import('@/lib/types/dto/products').MasterVersionDto[],
): import('@/lib/types/dto/products').MasterVersionDto[] {
  const result: import('@/lib/types/dto/products').MasterVersionDto[] = [];
  const walk = (nodes: typeof result) => {
    for (const n of nodes) {
      result.push(n);
      if (n.children?.length) walk(n.children);
    }
  };
  walk(versions);
  return result;
}
