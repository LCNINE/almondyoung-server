'use client';

import { FormSelect } from '@/components/common/form';
import { useUpstreamAvailable } from '@/components/layout/tenant-shell/shell-brand-context';
import { Label } from '@/components/ui/label';
import { useSuppliers } from '@/lib/services/inventory/queries';
import { useShippingGroups } from '@/lib/services/medusa-shipping-groups';
import type { BasicInformationFormValues } from '../../products-detail/components/general/basic-information-model';
import { ShippingInfoBlock } from '../../products-detail/components/general/shipping-info-block';

const NO_SUPPLIER = 'none';

type Props = {
  info: BasicInformationFormValues;
  blockedReason: string | null;
  onChange: (change: Partial<BasicInformationFormValues>) => void;
};

export function ShippingSection({ info, blockedReason, onChange }: Props) {
  const available = useUpstreamAvailable('medusa');
  const { data: groups } = useShippingGroups(available);
  const { data: suppliers } = useSuppliers({ limit: 100 });

  return (
    <>
      {available && (
        <ShippingInfoBlock
          value={info.shippingGroupCode}
          onChange={(shippingGroupCode) => onChange({ shippingGroupCode })}
          groups={groups}
          digital={info.fulfillmentKind === 'digital'}
          blockedReason={blockedReason}
        />
      )}
      <div className="flex max-w-md flex-col gap-2">
        <Label>공급처</Label>
        <FormSelect
          options={[
            { value: NO_SUPPLIER, label: '공급처 없음' },
            ...(suppliers?.data ?? []).map((supplier) => ({
              value: supplier.id,
              label: supplier.name,
            })),
          ]}
          value={info.supplierId ?? NO_SUPPLIER}
          onValueChange={(value) =>
            onChange({ supplierId: value === NO_SUPPLIER ? null : value })
          }
          placeholder="공급처 선택"
          disabled={blockedReason !== null}
        />
      </div>
    </>
  );
}
