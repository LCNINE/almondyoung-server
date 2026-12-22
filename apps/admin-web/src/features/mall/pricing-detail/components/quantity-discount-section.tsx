'use client';

import { useMemo, useState } from 'react';
import { toast } from 'sonner';
import { PermissionReadOnly } from '@/components/auth/permission-read-only';
import { usePermissionCheck } from '@/hooks/use-permission';
import {
  combinationOf,
  serverViolations,
  type UpsertQuantityDiscountDto,
} from '@/lib/pricing/quantity-discount';
import { useSaveQuantityDiscount } from '@/lib/services/products/mutations';
import {
  useVersionDetail,
  useVersionQuantityDiscount,
} from '@/lib/services/products/queries';
import {
  saveErrorMessage,
  toPricingVariantsFromVersion,
  violationsForVersion,
  type RejectedQuantityDiscountSave,
} from '../pricing-detail-model';
import { useVariantPriceSets } from '../use-variant-price-sets';
import {
  QuantityDiscountPanel,
  type PreviewVariant,
} from './quantity-discount-panel';

type Props = { masterId: string; versionId: string; readonly: boolean };

export function QuantityDiscountSection({
  masterId,
  versionId,
  readonly,
}: Props) {
  const { data: version } = useVersionDetail(masterId, versionId);
  const { data: quantityDiscount, isLoading } = useVersionQuantityDiscount(
    masterId,
    versionId
  );
  const variants = useMemo(
    () => toPricingVariantsFromVersion(version?.variants ?? []),
    [version?.variants]
  );
  const priceSets = useVariantPriceSets(variants, versionId, masterId);
  const combinationByVariant = useMemo(
    () =>
      new Map(
        (version?.variants ?? []).map((v) => [
          v.id,
          combinationOf((v.optionValues ?? []).map((o) => o.id)),
        ])
      ),
    [version?.variants]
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
    [variants, priceSets, combinationByVariant]
  );
  const saveQuantityDiscount = useSaveQuantityDiscount();
  const [rejected, setRejected] = useState<RejectedQuantityDiscountSave | null>(
    null
  );
  const { canRun } = usePermissionCheck();

  const handleSave = (dto: UpsertQuantityDiscountDto) => {
    setRejected(null);
    saveQuantityDiscount.mutate(
      { masterId, versionId, dto },
      {
        onSuccess: () =>
          toast.success(
            dto.tiers.length === 0 && dto.variantOverrides.length === 0
              ? '수량 할인 구간표를 지웠습니다.'
              : '수량 할인을 저장했습니다. 버전을 발행하면 쇼핑몰에 반영됩니다.'
          ),
        onError: (e: unknown) => {
          const violations = serverViolations(e);
          setRejected({ versionId, violations });
          toast.error(
            violations.length > 0
              ? '구간표에 맞지 않는 값이 있습니다. 표시된 행을 고쳐 주세요.'
              : saveErrorMessage(e)
          );
        },
      }
    );
  };

  if (isLoading) {
    return (
      <p className="p-6 text-center text-sm text-muted-foreground">
        수량 할인 로딩 중...
      </p>
    );
  }

  return (
    <PermissionReadOnly run={useSaveQuantityDiscount}>
      <QuantityDiscountPanel
        key={versionId}
        saved={quantityDiscount}
        variants={previewVariants}
        maxQuantity={version?.maxQuantity ?? null}
        readonly={readonly}
        canSave={canRun(useSaveQuantityDiscount)}
        isSaving={saveQuantityDiscount.isPending}
        serverViolations={violationsForVersion(rejected, versionId)}
        onSave={handleSave}
      />
    </PermissionReadOnly>
  );
}
