'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { ChevronDown } from 'lucide-react';
import { toast } from 'sonner';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { ShellLink } from '@/components/layout/tenant-shell/shell-link';
import {
  useCreateSku,
  useUpdateSku,
  useSkuGroups,
  useDeliveryProfiles,
  useSuppliers,
} from '@/lib/services/inventory';
import { useSku } from '@/lib/services/inventory';
import { directDeliverySuppliers } from '@/lib/utils/direct-delivery-suppliers';
import type { SkuResponseDto, CreateSkuDto } from '@/lib/types/dto/inventory';
import { cn } from '@/lib/utils/cn';
import {
  CHECK_LABEL,
  LABEL_CELL,
  MUTED,
  PRIMARY_BUTTON,
  SELECT_ARROW,
  SELECT_CHIP,
  SMALL_BUTTON,
  VALUE_CELL,
} from '@/features/order/matching/components/mockup-styles';
import { BarcodeListSection } from '../barcode-list-section';
import {
  deliveryProfileMissing,
  requiresDeliveryProfile,
} from '../../lib/delivery-profile-requirement';
import {
  directSupplierMissing,
  supplierIdsPayload,
} from '../../lib/direct-supplier-requirement';

const STOCK_TYPE_OPTIONS = [
  { value: 'physical', label: '사입' },
  { value: 'infinite', label: '무제한' },
  { value: 'drop_shipped', label: '직배' },
  { value: 'consignment', label: '위탁' },
];

const DIRECT_SUPPLIER_REQUIRED = '직배 SKU 는 직배 입점사가 필요합니다.';

const INPUT =
  'h-[30px] w-full rounded-[3px] border border-[#bbb] px-2 text-[13px] placeholder:text-[#999]';

const SELECT = cn(SELECT_CHIP, 'h-[30px] text-[13px]');

const CREATE_LINK = cn(
  SMALL_BUTTON,
  'inline-flex h-[30px] shrink-0 items-center no-underline'
);

function hasBatchim(word: string): boolean {
  const code = word.charCodeAt(word.length - 1) - 0xac00;

  return code >= 0 && code <= 11171 && code % 28 !== 0;
}

function missingNotice(fields: string[]): string {
  const joined = fields
    .map((field, i) =>
      i < fields.length - 1 ? field + (hasBatchim(field) ? '과' : '와') : field
    )
    .join(' ');
  const last = fields[fields.length - 1];

  return `${joined}${hasBatchim(last) ? '을' : '를'} 넣어 주세요`;
}

type Props = {
  open: boolean;
  sku: SkuResponseDto | null;
  onOpenChange: (open: boolean) => void;
};

type FormState = {
  name: string;
  businessProductName: string;
  stockType: string;
  groupId: string;
  deliveryProfileId: string;
  directSupplierId: string;
};

const DEFAULT_FORM: FormState = {
  name: '',
  businessProductName: '',
  stockType: 'physical',
  groupId: '',
  deliveryProfileId: '',
  directSupplierId: '',
};

// 원래 직배 입점사 = SKU 에 연결된 공급사 중 직배 목록에 있는 첫 번째.
function originalDirectSupplierId(
  sku: SkuResponseDto,
  directSupplierIds: ReadonlySet<string>
): string {
  return sku.suppliers.find((s) => directSupplierIds.has(s.id))?.id ?? '';
}

function formFromSku(
  sku: SkuResponseDto,
  directSupplierIds: ReadonlySet<string>
): FormState {
  return {
    name: sku.name,
    businessProductName: sku.businessProductName ?? '',
    stockType: sku.stockType,
    groupId: sku.groupId ?? '',
    deliveryProfileId: sku.deliveryProfileId ?? '',
    directSupplierId: originalDirectSupplierId(sku, directSupplierIds),
  };
}

export function SkuFormDialog({ open, sku, onOpenChange }: Props) {
  const isEdit = !!sku;
  const [form, setForm] = useState<FormState>(DEFAULT_FORM);
  const [serverNotice, setServerNotice] = useState('');

  const createMutation = useCreateSku();
  const updateMutation = useUpdateSku();
  const { data: groups } = useSkuGroups();
  const {
    data: profiles = [],
    isLoading: profilesLoading,
    isError: profilesError,
  } = useDeliveryProfiles();
  const {
    data: directSuppliers,
    isLoading: directSuppliersLoading,
    isError: directSuppliersError,
  } = useSuppliers({ isDirectDelivery: true, limit: 100 });
  // 목록에 들었다고 직배가 아니다 — 파라미터를 모르는 core 는 전부를 준다(행의 플래그로 판정)
  const directList = directDeliverySuppliers(directSuppliers?.data);
  const directSupplierIds = new Set(directList.map((s) => s.id));
  const originalDirectId = sku
    ? originalDirectSupplierId(sku, directSupplierIds)
    : '';
  const original = sku
    ? {
        stockType: sku.stockType,
        deliveryProfileId: sku.deliveryProfileId ?? '',
        directSupplierId: originalDirectId,
      }
    : null;

  // 편집 시 최신 SKU 데이터(바코드 포함) 가져오기
  const { data: freshSku } = useSku(sku?.id ?? '');

  useEffect(() => {
    if (open) {
      setForm(sku ? formFromSku(sku, directSupplierIds) : DEFAULT_FORM);
      setServerNotice('');
    }
    // 직배 목록이 늦게 와도 폼 입력을 덮지 않도록 목록 도착은 의존성에서 뺀다 — 아래 별도 효과가 빈 칸만 채운다.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, sku]);

  useEffect(() => {
    if (open && sku && originalDirectId) {
      setForm((prev) =>
        prev.directSupplierId
          ? prev
          : { ...prev, directSupplierId: originalDirectId }
      );
    }
  }, [open, sku, originalDirectId]);

  const set = (field: keyof FormState) => (value: string) =>
    setForm((prev) => ({ ...prev, [field]: value }));

  const missing = [
    !form.name.trim() && '상품명',
    deliveryProfileMissing({
      original,
      stockType: form.stockType,
      deliveryProfileId: form.deliveryProfileId,
    }) && '배송 프로필',
    directSupplierMissing({
      original,
      stockType: form.stockType,
      directSupplierId: form.directSupplierId,
    }) && '직배 입점사',
  ].filter((field): field is string => !!field);

  const handleSubmit = async () => {
    if (missing.length > 0) return;

    const profileChanged =
      form.deliveryProfileId !== (original?.deliveryProfileId ?? '');
    const payload: CreateSkuDto = {
      name: form.name.trim(),
      businessProductName: form.businessProductName || undefined,
      stockType: form.stockType as CreateSkuDto['stockType'],
      skuGroupId: form.groupId || undefined,
      // 수정에선 바뀌었을 때만 보낸다('' → null 은 지움). 생성에선 고른 값만.
      ...(isEdit
        ? profileChanged
          ? { deliveryProfileId: form.deliveryProfileId || null }
          : {}
        : form.deliveryProfileId
          ? { deliveryProfileId: form.deliveryProfileId }
          : {}),
      ...supplierIdsPayload({
        // 목록 행이 아니라 방금 받은 SKU 의 연결 — 낡은 행으로 갈아 끼우면 그 사이 붙은 연결이 지워진다
        linkedSupplierIds: ((freshSku ?? sku)?.suppliers ?? []).map(
          (s) => s.id
        ),
        directSupplierIds,
        originalDirectSupplierId: originalDirectId,
        directSupplierId: form.directSupplierId,
        stockType: form.stockType,
      }),
    };

    setServerNotice('');

    try {
      if (isEdit) {
        await updateMutation.mutateAsync({ id: sku.id, data: payload });
        toast.success('재고 상품을 수정했습니다.');
      } else {
        await createMutation.mutateAsync(payload);
        toast.success('재고 상품을 등록했습니다.');
      }

      onOpenChange(false);
    } catch (e: any) {
      if (e?.response?.data?.code === 'SKU_DIRECT_SUPPLIER_REQUIRED') {
        setServerNotice(DIRECT_SUPPLIER_REQUIRED);

        return;
      }

      const msg =
        e?.response?.data?.message ?? e?.message ?? '오류가 발생했습니다.';
      toast.error(msg);
    }
  };

  const isPending = createMutation.isPending || updateMutation.isPending;
  const notice = missing.length > 0 ? missingNotice(missing) : serverNotice;
  const required = <span className="ml-0.5 text-[#c00]">*</span>;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        aria-describedby={undefined}
        showCloseButton={false}
        className="flex max-h-[86vh] w-[620px] max-w-[92%] flex-col gap-0 rounded-[4px] border-0 p-0 text-[13px] text-[#333] shadow-[0_8px_30px_rgba(0,0,0,0.25)] sm:max-w-[620px]"
      >
        <div className="flex items-center justify-between border-b-2 border-b-[#066d9b] px-[18px] py-3.5">
          <DialogTitle className="text-[15px] font-bold">
            {isEdit ? '재고 상품 수정' : '재고 상품 등록'}
          </DialogTitle>
          <button
            type="button"
            className={SMALL_BUTTON}
            onClick={() => onOpenChange(false)}
          >
            닫기
          </button>
        </div>

        <div className="flex min-h-0 flex-col gap-3 overflow-y-auto px-[18px] py-3.5">
          <table className="w-full border-collapse border-t-2 border-t-[#066d9b]">
            <tbody>
              <tr>
                <th scope="row" className={cn(LABEL_CELL, 'w-[130px]')}>
                  <label htmlFor="sku-form-name">상품명</label>
                  {required}
                </th>
                <td className={VALUE_CELL}>
                  <input
                    id="sku-form-name"
                    type="text"
                    className={INPUT}
                    value={form.name}
                    onChange={(e) => set('name')(e.target.value)}
                    placeholder="예: J-Curl Lash 0.15mm 10mm"
                  />
                </td>
              </tr>
              <tr>
                <th scope="row" className={cn(LABEL_CELL, 'w-[130px]')}>
                  <label htmlFor="sku-form-business-name">
                    사업자용 상품명
                  </label>
                </th>
                <td className={VALUE_CELL}>
                  <input
                    id="sku-form-business-name"
                    type="text"
                    className={INPUT}
                    value={form.businessProductName}
                    onChange={(e) => set('businessProductName')(e.target.value)}
                    placeholder="없으면 비워 두세요"
                  />
                </td>
              </tr>
              <tr>
                <th scope="row" className={cn(LABEL_CELL, 'w-[130px]')}>
                  <label htmlFor="sku-form-group">그룹</label>
                </th>
                <td className={VALUE_CELL}>
                  <div className="flex items-center gap-1.5">
                    <span className="relative flex min-w-0 flex-1">
                      <select
                        id="sku-form-group"
                        className={SELECT}
                        value={form.groupId}
                        onChange={(e) => set('groupId')(e.target.value)}
                      >
                        <option value="">그룹 없음</option>
                        {(groups ?? []).map((g) => (
                          <option key={g.id} value={g.id}>
                            {g.name}
                          </option>
                        ))}
                      </select>
                      <ChevronDown
                        aria-hidden="true"
                        className={SELECT_ARROW}
                      />
                    </span>
                    <ShellLink
                      href="/inventory/sku-groups"
                      target="_blank"
                      rel="noopener noreferrer"
                      className={CREATE_LINK}
                    >
                      그룹 만들기
                    </ShellLink>
                  </div>
                </td>
              </tr>
              <tr>
                <th scope="row" className={cn(LABEL_CELL, 'w-[130px]')}>
                  재고 유형
                </th>
                <td className={VALUE_CELL}>
                  <div role="radiogroup" aria-label="재고 유형">
                    {STOCK_TYPE_OPTIONS.map((option) => (
                      <label key={option.value} className={CHECK_LABEL}>
                        <input
                          type="radio"
                          name="sku-form-stock-type"
                          value={option.value}
                          checked={form.stockType === option.value}
                          onChange={() => set('stockType')(option.value)}
                        />
                        {option.label}
                      </label>
                    ))}
                  </div>
                </td>
              </tr>
              <tr>
                <th scope="row" className={cn(LABEL_CELL, 'w-[130px]')}>
                  <label htmlFor="sku-form-delivery-profile">배송 프로필</label>
                  {requiresDeliveryProfile(form.stockType) && required}
                </th>
                <td className={VALUE_CELL}>
                  {profilesLoading ? (
                    <p className={cn(MUTED, 'm-0')}>불러오는 중…</p>
                  ) : profilesError ? (
                    <p className="m-0 text-[#c00]">
                      배송 프로필을 불러오지 못했습니다.
                    </p>
                  ) : profiles.length === 0 ? (
                    <p className="m-0 text-[#c00]">
                      배송 프로필이 없습니다 —{' '}
                      <Link
                        href="/inventory/delivery-profiles"
                        className="underline"
                      >
                        먼저 등록하세요
                      </Link>
                      .
                    </p>
                  ) : (
                    <div className="flex items-center gap-1.5">
                      <span className="relative flex min-w-0 flex-1">
                        <select
                          id="sku-form-delivery-profile"
                          className={SELECT}
                          value={form.deliveryProfileId}
                          onChange={(e) =>
                            set('deliveryProfileId')(e.target.value)
                          }
                        >
                          <option value="">
                            {isEdit ? '선택 안 함' : '선택하세요'}
                          </option>
                          {profiles.map((p) => (
                            <option key={p.id} value={p.id}>
                              {p.name}
                            </option>
                          ))}
                        </select>
                        <ChevronDown
                          aria-hidden="true"
                          className={SELECT_ARROW}
                        />
                      </span>
                      <ShellLink
                        href="/inventory/delivery-profiles"
                        target="_blank"
                        rel="noopener noreferrer"
                        className={CREATE_LINK}
                      >
                        배송 프로필 만들기
                      </ShellLink>
                    </div>
                  )}
                </td>
              </tr>
              {form.stockType === 'drop_shipped' && (
                <tr>
                  <th scope="row" className={cn(LABEL_CELL, 'w-[130px]')}>
                    <label htmlFor="sku-form-direct-supplier">
                      직배 입점사
                    </label>
                    {required}
                  </th>
                  <td className={VALUE_CELL}>
                    {directSuppliersLoading ? (
                      <p className={cn(MUTED, 'm-0')}>불러오는 중…</p>
                    ) : directSuppliersError ? (
                      <p className="m-0 text-[#c00]">
                        직배 입점사를 불러오지 못했습니다.
                      </p>
                    ) : directList.length === 0 ? (
                      <p className="m-0 text-[#c00]">
                        직배 공급사가 없습니다 —{' '}
                        <ShellLink
                          href="/inventory/suppliers"
                          className="underline"
                        >
                          공급사 화면에서 ‘직배’로 등록하세요
                        </ShellLink>
                        .
                      </p>
                    ) : (
                      <span className="relative flex w-full">
                        <select
                          id="sku-form-direct-supplier"
                          className={SELECT}
                          value={form.directSupplierId}
                          onChange={(e) =>
                            set('directSupplierId')(e.target.value)
                          }
                        >
                          <option value="">
                            {isEdit ? '선택 안 함' : '선택하세요'}
                          </option>
                          {directList.map((s) => (
                            <option key={s.id} value={s.id}>
                              {s.name}
                            </option>
                          ))}
                        </select>
                        <ChevronDown
                          aria-hidden="true"
                          className={SELECT_ARROW}
                        />
                      </span>
                    )}
                  </td>
                </tr>
              )}
            </tbody>
          </table>

          <p className={cn(MUTED, 'm-0')}>
            안전재고는 수요 통계로 계산합니다. 예외는{' '}
            <ShellLink
              href="/inventory/replenishment/rules?tab=skus"
              className="underline"
            >
              보충 규칙 &gt; SKU 예외
            </ShellLink>
            에서 둡니다.
          </p>

          {isEdit && (
            <div>
              <div className="mb-1.5 text-[13px] font-bold">바코드</div>
              <BarcodeListSection
                skuId={sku.id}
                barcodes={freshSku?.barcodes ?? sku.barcodes}
              />
            </div>
          )}
        </div>

        <div className="flex items-center justify-end gap-1.5 border-t border-[#ddd] px-[18px] py-3">
          {notice && (
            <p role="status" className={cn(MUTED, 'm-0 mr-auto')}>
              {notice}
            </p>
          )}
          <button
            type="button"
            className={cn(SMALL_BUTTON, 'h-8 px-3.5')}
            onClick={() => onOpenChange(false)}
          >
            취소
          </button>
          <button
            type="button"
            className={PRIMARY_BUTTON}
            disabled={missing.length > 0 || isPending}
            onClick={handleSubmit}
          >
            {isPending ? '저장 중…' : isEdit ? '저장' : '등록'}
          </button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
