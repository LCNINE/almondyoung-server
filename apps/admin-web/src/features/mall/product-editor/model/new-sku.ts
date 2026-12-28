import { parseServerError, record } from '@/lib/api/server-error';
import type { CreateSkuInputDto } from '@/lib/types/dto/matching';
import {
  deliveryProfileMissing,
  requiresDeliveryProfile,
} from '../../../inventory/skus/lib/delivery-profile-requirement';
import { directSupplierMissing } from '../../../inventory/skus/lib/direct-supplier-requirement';
import type { NamedSku } from './match-sku';

export const NEW_SKU_LIMIT = 500;

const NAME_LIMIT = 255;

export type StockType = NonNullable<CreateSkuInputDto['stockType']>;

export const STOCK_TYPES: { value: StockType; label: string; hint: string }[] =
  [
    {
      value: 'physical',
      label: '사입',
      hint: '사 와서 우리 창고에서 보내요.',
    },
    {
      value: 'consignment',
      label: '위탁',
      hint: '맡아 둔 상품을 우리 창고에서 보내요.',
    },
    {
      value: 'drop_shipped',
      label: '직배',
      hint: '입점사가 손님에게 바로 보내요.',
    },
    { value: 'infinite', label: '무제한', hint: '수량을 세지 않아요.' },
  ];

export type TakenName = { name: string; skus: NamedSku[] };

export function formatSkuName(
  productName: string,
  optionNames: string[]
): string {
  const name = productName.trim();

  return optionNames.length > 0 ? `${name} [${optionNames.join(' / ')}]` : name;
}

export function readTakenNames(error: unknown): TakenName[] {
  const { code, errors } = parseServerError(error);

  if (code !== 'SKU_NAME_TAKEN' || !Array.isArray(errors)) {
    return [];
  }

  return errors.flatMap((entry): TakenName[] => {
    const taken = record(entry);
    const name = taken?.name;
    const ids = taken?.skuIds;

    if (typeof name !== 'string' || !Array.isArray(ids)) {
      return [];
    }

    return [
      {
        name,
        skus: ids
          .filter((id): id is string => typeof id === 'string')
          .map((id) => ({ id, name })),
      },
    ];
  });
}

export type NewSkuValues = {
  stockType: StockType;
  deliveryProfileId: string;
  directSupplierId: string;
};

export function findNewSkuGap(
  names: string[],
  values: NewSkuValues
): string | null {
  if (names.some((name) => !name.trim())) {
    return '재고 이름을 써 주세요.';
  }

  if (names.some((name) => [...name.trim()].length > NAME_LIMIT)) {
    return `재고 이름은 ${NAME_LIMIT}자까지 쓸 수 있어요.`;
  }

  if (deliveryProfileMissing({ ...values, original: null })) {
    return '배송 프로필을 골라 주세요.';
  }

  if (directSupplierMissing({ ...values, original: null })) {
    return '직배 입점사를 골라 주세요.';
  }

  return null;
}

export function toNewSku(
  name: string,
  { stockType, deliveryProfileId, directSupplierId }: NewSkuValues
): CreateSkuInputDto {
  return {
    name: name.trim(),
    stockType,
    ...(requiresDeliveryProfile(stockType) && { deliveryProfileId }),
    ...(stockType === 'drop_shipped' && { supplierIds: [directSupplierId] }),
  };
}
