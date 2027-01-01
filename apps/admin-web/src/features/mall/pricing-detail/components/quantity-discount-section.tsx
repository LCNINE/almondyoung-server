'use client';

import { useCallback, useMemo, useRef, useState } from 'react';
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
import {
  useReportWork,
  type ReportWork,
  type SaveWith,
} from '../../use-report-work';
import { useVariantPriceSets } from '../use-variant-price-sets';
import {
  QuantityDiscountPanel,
  type PreviewVariant,
} from './quantity-discount-panel';

type Props = {
  masterId: string;
  versionId: string;
  readonly: boolean;
  onWorkChange?: ReportWork;
  onRefused?: (error: unknown) => void;
  saveWith?: SaveWith;
};

const TODAY_COPY = {
  description: undefined,
  removed: '수량 할인 구간표를 지웠습니다.',
  saved: '수량 할인을 저장했습니다. 버전을 발행하면 쇼핑몰에 반영됩니다.',
  invalid: '구간표에 맞지 않는 값이 있습니다. 표시된 행을 고쳐 주세요.',
  failed: undefined,
  loading: '수량 할인 로딩 중...',
};

const EDITOR_COPY = {
  description:
    '같은 옵션을 정한 수량 이상 담으면 개당 할인해요. 한쪽만 할인하려면 다른 쪽 칸을 비워 두세요(0%). 저장해도 쇼핑몰에는 아직 안 보여요.',
  removed: '수량 할인을 지웠어요.',
  saved: '수량 할인을 저장했어요. 쇼핑몰에는 아직 안 보여요.',
  invalid: '맞지 않는 값이 있어요. 표시된 줄을 고쳐 주세요.',
  failed: '저장하지 못했어요. 다시 시도해 주세요.',
  loading: '수량 할인을 불러오고 있어요.',
};

export function QuantityDiscountSection({
  masterId,
  versionId,
  readonly,
  onWorkChange,
  onRefused,
  saveWith,
}: Props) {
  const { data: version } = useVersionDetail(masterId, versionId);
  const {
    data: quantityDiscount,
    isLoading,
    refetch,
  } = useVersionQuantityDiscount(masterId, versionId);
  const variants = useMemo(
    () => toPricingVariantsFromVersion(version?.variants ?? []),
    [version?.variants]
  );
  const priceSets = useVariantPriceSets(variants, versionId, masterId);
  const infoByVariant = useMemo(
    () =>
      new Map(
        (version?.variants ?? []).map((v) => [
          v.id,
          {
            combination: combinationOf((v.optionValues ?? []).map((o) => o.id)),
            active: v.status === 'active',
          },
        ])
      ),
    [version?.variants]
  );
  const previewVariants = useMemo<PreviewVariant[]>(
    () =>
      variants.flatMap((v, i) => {
        const data = priceSets[i]?.data;
        const info = infoByVariant.get(v.id);

        return data && info
          ? [
              {
                variantId: v.id,
                name: v.name,
                basePrice: data.basePrice,
                membershipPrice: data.membershipPrice,
                ...info,
              },
            ]
          : [];
      }),
    [variants, priceSets, infoByVariant]
  );
  const saveQuantityDiscount = useSaveQuantityDiscount();
  const [rejected, setRejected] = useState<RejectedQuantityDiscountSave | null>(
    null
  );
  const { canRun } = usePermissionCheck();
  const copy = onWorkChange ? EDITOR_COPY : TODAY_COPY;
  const [dirty, setDirty] = useState(false);
  const [failed, setFailed] = useState(false);
  const [settling, setSettling] = useState(false);
  const saving = saveQuantityDiscount.isPending || settling;
  const lastValue = useRef<string | null>(null);
  const handleEdit = useCallback((nextDirty: boolean, value: string) => {
    setDirty(nextDirty);

    if (value !== lastValue.current) {
      lastValue.current = value;
      setFailed(false);
    }
  }, []);
  const unsavedWork = failed ? 'failed' : 'unsaved';
  const settledWork = dirty || failed ? unsavedWork : 'settled';

  useReportWork(onWorkChange, saving ? 'saving' : settledWork);

  const handleSave = async (dto: UpsertQuantityDiscountDto) => {
    const save = () =>
      saveQuantityDiscount.mutateAsync({ masterId, versionId, dto });

    setRejected(null);
    setFailed(false);
    setSettling(true);

    try {
      await (saveWith ? saveWith(save) : save());
      toast.success(
        dto.tiers.length === 0 && dto.variantOverrides.length === 0
          ? copy.removed
          : copy.saved
      );
      await refetch({ cancelRefetch: false });
    } catch (error) {
      const violations = serverViolations(error);
      setRejected({ versionId, violations });
      setFailed(true);
      onRefused?.(error);
      toast.error(
        violations.length > 0
          ? copy.invalid
          : saveErrorMessage(error, copy.failed)
      );
    } finally {
      setSettling(false);
    }
  };

  if (isLoading) {
    return (
      <p className="p-6 text-center text-sm text-muted-foreground">
        {copy.loading}
      </p>
    );
  }

  return (
    <PermissionReadOnly run={useSaveQuantityDiscount}>
      <fieldset
        className="contents"
        disabled={onWorkChange !== undefined && saving}
      >
        <QuantityDiscountPanel
          key={versionId}
          saved={quantityDiscount}
          variants={previewVariants}
          maxQuantity={version?.maxQuantity ?? null}
          readonly={readonly}
          canSave={canRun(useSaveQuantityDiscount)}
          isSaving={saveQuantityDiscount.isPending}
          serverViolations={violationsForVersion(rejected, versionId)}
          description={copy.description}
          onEdit={handleEdit}
          onSave={(dto) => void handleSave(dto)}
        />
      </fieldset>
    </PermissionReadOnly>
  );
}
