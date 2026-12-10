'use client';

import { Suspense, useEffect, useMemo, useState, type FormEvent } from 'react';
import { FolderTree, Pencil, Save } from 'lucide-react';
import { toast } from 'sonner';
import { CardErrorBoundary } from '@/components/admin-ui-experimental/common/card-error-boundary';
import { Container } from '@/components/admin-ui-experimental/common/container';
import { Header } from '@/components/admin-ui-experimental/common/header';
import { Can } from '@/components/auth/can';
import { BlockedReason } from '@/components/auth/blocked-reason';
import { usePermissionCheck } from '@/hooks/use-permission';
import { Button } from '@/components/ui/button';
import {
  Drawer,
  DrawerContent,
  DrawerDescription,
  DrawerFooter,
  DrawerHeader,
  DrawerTitle,
} from '@/components/ui/drawer';
import { FormSelect } from '@/components/common/form';
import { useUpstreamAvailable } from '@/components/layout/tenant-shell/shell-brand-context';
import type { ShippingGroup } from '@/lib/api/domains/medusa/shipping-groups';
import { useShippingGroups } from '@/lib/services/medusa-shipping-groups';
import { useSuppliers } from '@/lib/services/inventory/queries';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Spinner } from '@/components/ui/spinner';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import {
  useUpdateMasterVersion,
  useUpdateMembershipPriceVisibility,
  useUpdateMembersOnlyVisibility,
  useUpdateOverseas,
  useUpdateRequiresMembership,
  useUpdateShippingGroup,
} from '@/lib/services/products/mutations';
import { useCategoryTree } from '@/lib/services/products/queries';
import {
  useProductDetailSuspense,
  type ProductDetailView,
} from '@/lib/services/products/use-product-detail';
import {
  canEditBasicInformation,
  flattenCategoryTree,
  formatSelectedCategories,
  toBasicInformationFormValues,
  toBasicInformationUpdateDto,
  PRODUCT_INFO_FIELDS,
  type BasicInformationFormValues,
  type SelectableCategory,
} from './basic-information-model';
import { ProductCategorySelectionModal } from './category-selection-modal';
import { ShippingInfoBlock } from './shipping-info-block';

// Radix Select 는 빈 문자열 value 를 허용하지 않아 '없음' 을 나타낼 sentinel 이 필요하다.
const NO_SUPPLIER = 'none';
function labelByShippingGroupCode(
  groups: ShippingGroup[] | undefined,
  code: string | null
): string {
  if (!code) return '기본 설정 사용';
  return (groups ?? []).find((group) => group.code === code)?.name ?? code;
}

const STATUS_LABELS: Record<string, string> = {
  active: '활성',
  inactive: '판매중단',
  draft: '임시저장',
  archived: '보관',
};

function formatBool(v: boolean | null): string {
  if (v === null) return '-';
  return v ? '예' : '아니오';
}

function formatStatus(s: string | null): string {
  if (!s) return '-';
  return STATUS_LABELS[s] ?? s;
}

function formatFulfillmentKind(kind: 'physical' | 'digital' | null): string {
  if (kind === 'digital') return '디지털 (배송비 면제)';
  if (kind === 'physical') return '실물 (배송비 부과)';
  return '-';
}

function formatMoney(value: number | null | undefined): string {
  if (value == null) return '-';
  return `${value.toLocaleString('ko-KR')}원`;
}

function formatSeoKeywords(values: string[] | null): string {
  if (!values?.length) return '-';
  return values.join(', ');
}

function labelByCategoryId(
  options: SelectableCategory[],
  id: string
): string | null {
  return options.find((option) => option.id === id)?.pathLabel ?? null;
}

type Props = { masterId: string; versionId: string | null };

function ProductBasicInformationEditDrawer({
  masterId,
  detail,
  open,
  onOpenChange,
}: {
  masterId: string;
  detail: ProductDetailView;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const updateVersion = useUpdateMasterVersion();
  // 배송비 그룹의 정의는 Medusa 에 있다. 테넌트 셸에선 블록을 숨기고 코드는 비운 채(null) 저장된다.
  const shippingAvailable = useUpstreamAvailable('medusa');
  const { data: shippingGroups } = useShippingGroups(shippingAvailable);
  const { data: suppliers } = useSuppliers({ limit: 100 });
  const supplierOptions = useMemo(
    () => [
      { value: NO_SUPPLIER, label: '공급처 없음' },
      ...(suppliers?.data ?? []).map((supplier) => ({
        value: supplier.id,
        label: supplier.name,
      })),
    ],
    [suppliers?.data]
  );
  const [values, setValues] = useState<BasicInformationFormValues>(() =>
    toBasicInformationFormValues(detail)
  );
  const [categoryModalOpen, setCategoryModalOpen] = useState(false);
  const { data: categoryTree, isLoading: categoriesLoading } = useCategoryTree({
    includeInactive: true,
  });
  const categoryOptions = useMemo(
    () => flattenCategoryTree(categoryTree?.categories ?? []),
    [categoryTree?.categories]
  );
  const selectedCategorySummary = useMemo(() => {
    const fallbackLabels = new Map(
      detail.categories.map((category) => [category.id, category.name])
    );
    const labels = values.categoryIds.map(
      (id) =>
        labelByCategoryId(categoryOptions, id) ?? fallbackLabels.get(id) ?? id
    );
    return labels.length > 0 ? labels.join(', ') : '-';
  }, [categoryOptions, detail.categories, values.categoryIds]);
  const primaryCategoryLabel = values.primaryCategoryId
    ? (labelByCategoryId(categoryOptions, values.primaryCategoryId) ??
      detail.categories.find(
        (category) => category.id === values.primaryCategoryId
      )?.name ??
      null)
    : null;

  useEffect(() => {
    if (open) {
      setValues(toBasicInformationFormValues(detail));
    }
  }, [open, detail]);

  const nameIsInvalid = values.name.trim().length === 0;
  const canSubmit =
    Boolean(detail.versionId) && !nameIsInvalid && !updateVersion.isPending;

  const setValue = <K extends keyof BasicInformationFormValues>(
    key: K,
    value: BasicInformationFormValues[K]
  ) => {
    setValues((current) => ({ ...current, [key]: value }));
  };

  const handleOpenChange = (nextOpen: boolean) => {
    if (updateVersion.isPending) return;
    onOpenChange(nextOpen);
  };

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!detail.versionId || !canSubmit) return;

    updateVersion.mutate(
      {
        masterId,
        versionId: detail.versionId,
        dto: toBasicInformationUpdateDto(values),
      },
      {
        onSuccess: () => {
          toast.success('기본 정보를 저장했습니다.');
          onOpenChange(false);
        },
        onError: (error) => {
          toast.error(
            error instanceof Error
              ? error.message
              : '기본 정보 저장에 실패했습니다.'
          );
        },
      }
    );
  };

  return (
    <>
      <Drawer open={open} onOpenChange={handleOpenChange} direction="right">
        <DrawerContent>
          <form onSubmit={handleSubmit} className="flex flex-col h-full">
            <DrawerHeader>
              <DrawerTitle>기본 정보 수정</DrawerTitle>
              <DrawerDescription>
                draft version의 상품명, 브랜드, SEO, 카테고리, 구매 제한
                플래그를 수정합니다.
              </DrawerDescription>
            </DrawerHeader>

            <div className="flex flex-col flex-1 gap-4 px-4 pb-4 overflow-auto">
              <div className="flex flex-col gap-2">
                <Label htmlFor="product-basic-name">상품명</Label>
                <Input
                  id="product-basic-name"
                  value={values.name}
                  onChange={(event) => setValue('name', event.target.value)}
                  aria-invalid={nameIsInvalid}
                  disabled={updateVersion.isPending}
                />
                {nameIsInvalid && (
                  <p className="text-sm text-destructive">
                    상품명은 비워둘 수 없습니다.
                  </p>
                )}
              </div>

              <div className="flex flex-col gap-2">
                <Label htmlFor="product-basic-brand">브랜드</Label>
                <Input
                  id="product-basic-brand"
                  value={values.brand}
                  onChange={(event) => setValue('brand', event.target.value)}
                  placeholder="브랜드명을 입력하세요."
                  disabled={updateVersion.isPending}
                />
              </div>

              <div className="flex flex-col gap-2">
                <Label htmlFor="product-basic-supplier">공급처</Label>
                <FormSelect
                  options={supplierOptions}
                  value={values.supplierId ?? NO_SUPPLIER}
                  onValueChange={(v) =>
                    setValue('supplierId', v === NO_SUPPLIER ? null : v)
                  }
                  placeholder="공급처 선택"
                  disabled={updateVersion.isPending}
                />
              </div>

              <div className="grid grid-cols-2 gap-4">
                <div className="flex flex-col gap-2">
                  <Label htmlFor="product-basic-supply-price">공급가</Label>
                  <Input
                    id="product-basic-supply-price"
                    inputMode="numeric"
                    value={values.supplyPriceText}
                    onChange={(event) =>
                      setValue('supplyPriceText', event.target.value)
                    }
                    placeholder="매입 단가 (원)"
                    disabled={updateVersion.isPending}
                  />
                </div>
                <div className="flex flex-col gap-2">
                  <Label htmlFor="product-basic-market-price">시장가</Label>
                  <Input
                    id="product-basic-market-price"
                    inputMode="numeric"
                    value={values.marketPriceText}
                    onChange={(event) =>
                      setValue('marketPriceText', event.target.value)
                    }
                    placeholder="정가 (원)"
                    disabled={updateVersion.isPending}
                  />
                </div>
              </div>

              {shippingAvailable && (
                <ShippingInfoBlock
                  value={values.shippingGroupCode}
                  onChange={(next) => setValue('shippingGroupCode', next)}
                  groups={shippingGroups}
                  disabled={updateVersion.isPending}
                  digital={values.fulfillmentKind === 'digital'}
                />
              )}

              <div className="flex flex-col gap-2">
                <Label htmlFor="product-basic-seo-title">SEO 제목</Label>
                <Input
                  id="product-basic-seo-title"
                  value={values.seoTitle}
                  onChange={(event) => setValue('seoTitle', event.target.value)}
                  placeholder="검색 결과에 노출할 제목"
                  disabled={updateVersion.isPending}
                />
              </div>

              <div className="flex flex-col gap-2">
                <Label htmlFor="product-basic-seo-description">SEO 설명</Label>
                <Textarea
                  id="product-basic-seo-description"
                  value={values.seoDescription}
                  onChange={(event) =>
                    setValue('seoDescription', event.target.value)
                  }
                  placeholder="검색 결과에 노출할 설명"
                  disabled={updateVersion.isPending}
                  className="min-h-24"
                />
              </div>

              <div className="flex flex-col gap-2">
                <Label htmlFor="product-basic-seo-keywords">SEO 키워드</Label>
                <Input
                  id="product-basic-seo-keywords"
                  value={values.seoKeywordsText}
                  onChange={(event) =>
                    setValue('seoKeywordsText', event.target.value)
                  }
                  placeholder="쉼표 또는 줄바꿈으로 구분"
                  disabled={updateVersion.isPending}
                />
              </div>

              <div className="flex flex-col gap-3 p-3 border rounded-md">
                <div className="flex flex-col gap-1">
                  <Label>상품정보</Label>
                  <p className="text-sm text-muted-foreground">
                    스토어프론트 상품 상세의 «상품정보» 표에 그대로 실립니다.
                    비워 두면 그 행은 빈칸으로 나갑니다.
                  </p>
                </div>
                <div className="grid grid-cols-2 gap-4">
                  {PRODUCT_INFO_FIELDS.map(
                    ({ key, label, placeholder, multiline }) => (
                      <div
                        key={key}
                        className={`flex flex-col gap-2 ${multiline ? 'col-span-2' : ''}`}
                      >
                        <Label htmlFor={`product-info-${key}`}>{label}</Label>
                        {multiline ? (
                          <Textarea
                            id={`product-info-${key}`}
                            value={values.productInfo[key] ?? ''}
                            onChange={(event) =>
                              setValue('productInfo', {
                                ...values.productInfo,
                                [key]: event.target.value,
                              })
                            }
                            placeholder={placeholder}
                            disabled={updateVersion.isPending}
                            className="min-h-24"
                          />
                        ) : (
                          <Input
                            id={`product-info-${key}`}
                            value={values.productInfo[key] ?? ''}
                            onChange={(event) =>
                              setValue('productInfo', {
                                ...values.productInfo,
                                [key]: event.target.value,
                              })
                            }
                            placeholder={placeholder}
                            disabled={updateVersion.isPending}
                          />
                        )}
                      </div>
                    )
                  )}
                </div>
              </div>

              <div className="flex flex-col gap-3 p-3 border rounded-md">
                <div className="flex items-center justify-between gap-3">
                  <div className="flex flex-col min-w-0 gap-1">
                    <Label>카테고리</Label>
                    <p className="text-sm line-clamp-2 text-muted-foreground">
                      {selectedCategorySummary}
                    </p>
                    {primaryCategoryLabel && (
                      <p className="text-sm text-muted-foreground">
                        대표: {primaryCategoryLabel}
                      </p>
                    )}
                  </div>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={updateVersion.isPending}
                    onClick={() => setCategoryModalOpen(true)}
                  >
                    <FolderTree data-icon="inline-start" />
                    선택
                  </Button>
                </div>
              </div>

              <div className="flex flex-col gap-3 p-3 border rounded-md">
                <div className="flex items-center justify-between gap-3">
                  <div className="flex flex-col gap-1">
                    <Label htmlFor="product-basic-digital">디지털 상품</Label>
                    <p className="text-sm text-muted-foreground">
                      배송이 필요 없는 디지털 상품으로 설정합니다. 활성화하면
                      배송비가 부과되지 않습니다.
                    </p>
                  </div>
                  <Switch
                    id="product-basic-digital"
                    checked={values.fulfillmentKind === 'digital'}
                    onCheckedChange={(checked) =>
                      setValue(
                        'fulfillmentKind',
                        checked ? 'digital' : 'physical'
                      )
                    }
                    disabled={updateVersion.isPending}
                  />
                </div>

                <div className="flex items-center justify-between gap-3">
                  <div className="flex flex-col gap-1">
                    <Label htmlFor="product-basic-wholesale">도매 전용</Label>
                    <p className="text-sm text-muted-foreground">
                      도매 운영 대상 상품으로 제한합니다.
                    </p>
                  </div>
                  <Switch
                    id="product-basic-wholesale"
                    checked={values.isWholesaleOnly}
                    onCheckedChange={(checked) =>
                      setValue('isWholesaleOnly', checked)
                    }
                    disabled={updateVersion.isPending}
                  />
                </div>

                <div className="flex items-center justify-between gap-3">
                  <div className="flex flex-col gap-1">
                    <Label htmlFor="product-basic-overseas">해외직구</Label>
                    <p className="text-sm text-muted-foreground">
                      해외 배송 상품일 시 체크해주세요. 체크 시 주문 단계에서
                      개인통관고유부호 입력이 필수가 됩니다.
                    </p>
                  </div>
                  <Switch
                    id="product-basic-overseas"
                    checked={values.isOverseas}
                    onCheckedChange={(checked) =>
                      setValue('isOverseas', checked)
                    }
                    disabled={updateVersion.isPending}
                  />
                </div>

                <div className="flex items-center justify-between gap-3">
                  <div className="flex flex-col gap-1">
                    <Label htmlFor="product-basic-addon-only">
                      추가 상품 전용
                    </Label>
                    <p className="text-sm text-muted-foreground">
                      켜면 상품 목록·검색에서 숨기고, 다른 상품의 선택 옵션으로만 팝니다.
                    </p>
                  </div>
                  <Switch
                    id="product-basic-addon-only"
                    checked={values.isAddonOnly}
                    onCheckedChange={(checked) =>
                      setValue('isAddonOnly', checked)
                    }
                    disabled={updateVersion.isPending}
                  />
                </div>

                <div className="flex items-center justify-between gap-3">
                  <div className="flex flex-col gap-1">
                    <Label htmlFor="product-basic-membership">
                      멤버십가 비공개
                    </Label>
                    <p className="text-sm text-muted-foreground">
                      비회원에게 멤버십가 숫자 대신 &ldquo;멤버십 회원
                      공개&rdquo;를 표시합니다. 상품 노출과 일반가 구매는
                      제한되지 않습니다.
                    </p>
                  </div>
                  <Switch
                    id="product-basic-membership"
                    checked={values.hideMembershipPriceForNonMembers}
                    onCheckedChange={(checked) =>
                      setValue('hideMembershipPriceForNonMembers', checked)
                    }
                    disabled={updateVersion.isPending}
                  />
                </div>

                <div className="flex items-center justify-between gap-3">
                  <div className="flex flex-col gap-1">
                    <Label htmlFor="product-basic-members-only">
                      멤버십 회원 전용 노출
                    </Label>
                    <p className="text-sm text-muted-foreground">
                      비회원의 상품 목록, 검색 결과, 상세 접근에서 숨깁니다.
                    </p>
                  </div>
                  <Switch
                    id="product-basic-members-only"
                    checked={values.isVisibleToMembersOnly}
                    onCheckedChange={(checked) =>
                      setValue('isVisibleToMembersOnly', checked)
                    }
                    disabled={updateVersion.isPending}
                  />
                </div>
              </div>
            </div>

            <DrawerFooter className="border-t sm:flex-row sm:justify-end">
              <Button
                type="button"
                variant="outline"
                disabled={updateVersion.isPending}
                onClick={() => onOpenChange(false)}
              >
                취소
              </Button>
              <Button type="submit" disabled={!canSubmit}>
                {updateVersion.isPending ? (
                  <Spinner size="sm" />
                ) : (
                  <Save data-icon="inline-start" />
                )}
                {updateVersion.isPending ? '저장 중...' : '저장'}
              </Button>
            </DrawerFooter>
          </form>
        </DrawerContent>
      </Drawer>
      <ProductCategorySelectionModal
        open={categoryModalOpen}
        onOpenChange={setCategoryModalOpen}
        tree={categoryTree?.categories ?? []}
        isLoading={categoriesLoading}
        selectedIds={values.categoryIds}
        primaryCategoryId={values.primaryCategoryId}
        disabled={updateVersion.isPending}
        onApply={(categoryIds, primaryCategoryId) => {
          setValues((current) => ({
            ...current,
            categoryIds,
            primaryCategoryId,
          }));
        }}
      />
    </>
  );
}

function ProductDetailGeneralContent({ masterId, versionId }: Props) {
  const { data } = useProductDetailSuspense(masterId, versionId);
  const [editOpen, setEditOpen] = useState(false);
  const canEdit = canEditBasicInformation(data);
  const updateMembershipPriceVisibility = useUpdateMembershipPriceVisibility(
    masterId,
    versionId
  );
  const updateMembersOnlyVisibility = useUpdateMembersOnlyVisibility(
    masterId,
    versionId
  );
  const updateOverseas = useUpdateOverseas(masterId, versionId);
  const updateRequiresMembership = useUpdateRequiresMembership(
    masterId,
    versionId
  );
  const updateShippingGroup = useUpdateShippingGroup(masterId, versionId);
  const shippingAvailable = useUpstreamAvailable('medusa');
  // 멤버십 노출 스위치는 채널 어댑터가 테넌트 1 스토어로 옮긴다 — 테넌트 셸에는 그 스토어가 없다.
  const channelExposureAvailable = useUpstreamAvailable('channel-adapter');
  const { data: shippingGroups } = useShippingGroups(shippingAvailable);
  const { blockedReason } = usePermissionCheck();
  const membershipPriceReason = blockedReason(useUpdateMembershipPriceVisibility);
  const membersOnlyReason = blockedReason(useUpdateMembersOnlyVisibility);
  const requiresMembershipReason = blockedReason(useUpdateRequiresMembership);
  const shippingGroupReason = blockedReason(useUpdateShippingGroup);
  const overseasReason = blockedReason(useUpdateOverseas);

  function handleShippingGroupChange(value: string) {
    const nextCode = value ? value : null;
    updateShippingGroup.mutate(nextCode, {
      onSuccess: () =>
        toast.success(
          `배송비 그룹을 '${labelByShippingGroupCode(shippingGroups, nextCode)}'(으)로 변경했습니다.`
        ),
      onError: () => toast.error('배송비 그룹 변경에 실패했습니다.'),
    });
  }

  const rows: { key: string; value: string }[] = [
    { key: '이름', value: data.name },
    { key: '브랜드', value: data.brand ?? '-' },
    { key: '공급가', value: formatMoney(data.supplyPrice) },
    { key: '시장가', value: formatMoney(data.marketPrice) },
    { key: '상태', value: formatStatus(data.status) },
    { key: '배송 유형', value: formatFulfillmentKind(data.fulfillmentKind) },
    ...(shippingAvailable
      ? [
          {
            key: '배송비 그룹',
            value:
              data.fulfillmentKind === 'digital'
                ? '-'
                : labelByShippingGroupCode(shippingGroups, data.shippingGroupCode),
          },
        ]
      : []),
    { key: '도매 전용', value: formatBool(data.isWholesaleOnly) },
    { key: '해외직구', value: formatBool(data.isOverseas) },
    { key: '추가 상품 전용', value: formatBool(data.isAddonOnly) },
    { key: 'SEO 제목', value: data.seoTitle ?? '-' },
    { key: 'SEO 설명', value: data.seoDescription ?? '-' },
    { key: 'SEO 키워드', value: formatSeoKeywords(data.seoKeywords) },
    { key: '카테고리', value: formatSelectedCategories(data.categories) },
    ...PRODUCT_INFO_FIELDS.map(({ key, label }) => ({
      key: label,
      value: data.productInfo?.[key]?.trim() || '-',
    })),
    { key: '등록일', value: data.createdAt },
    { key: '수정일', value: data.updatedAt },
  ];

  function handleMembershipPriceVisibilityChange(checked: boolean) {
    updateMembershipPriceVisibility.mutate(checked, {
      onSuccess: () =>
        toast.success(
          checked
            ? '멤버십가를 멤버십 회원에게만 공개합니다.'
            : '멤버십가를 전체 공개합니다.'
        ),
      onError: () => toast.error('멤버십가 공개 설정 변경에 실패했습니다.'),
    });
  }

  function handleMembersOnlyVisibilityChange(checked: boolean) {
    updateMembersOnlyVisibility.mutate(checked, {
      onSuccess: () =>
        toast.success(
          checked
            ? '비회원에게 상품을 숨깁니다.'
            : '비회원에게 상품을 노출합니다.'
        ),
      onError: () =>
        toast.error('멤버십 회원 전용 노출 설정 변경에 실패했습니다.'),
    });
  }

  function handleOverseasChange(checked: boolean) {
    updateOverseas.mutate(checked, {
      onSuccess: () =>
        toast.success(
          checked
            ? '해외직구 상품으로 설정했습니다.'
            : '해외직구 설정을 해제했습니다.'
        ),
      onError: () => toast.error('해외직구 설정 변경에 실패했습니다.'),
    });
  }

  function handleRequiresMembershipChange(checked: boolean) {
    updateRequiresMembership.mutate(checked, {
      onSuccess: () =>
        toast.success(
          checked
            ? '멤버십 회원만 구매할 수 있습니다. 비회원·일반회원에게는 품절로 표시됩니다.'
            : '멤버십 전용 구매를 해제했습니다.'
        ),
      onError: () => toast.error('멤버십 전용 구매 설정 변경에 실패했습니다.'),
    });
  }

  return (
    <>
      <Header
        title="기본 정보"
        subtitle={
          !canEdit
            ? '기본 정보는 draft version에서만 수정할 수 있습니다.'
            : undefined
        }
        right={
          canEdit ? (
            <Can run={useUpdateMasterVersion}>
              <Button
                size="sm"
                variant="outline"
                onClick={() => setEditOpen(true)}
              >
                <Pencil data-icon="inline-start" />
                수정
              </Button>
            </Can>
          ) : null
        }
      />
      <div className="divide-y">
        {rows.map(({ key, value }) => (
          <div key={key} className="grid grid-cols-2 p-3">
            <div className="text-sm font-medium text-gray-500">{key}</div>
            <div className="text-sm">{value}</div>
          </div>
        ))}
        <div className="flex flex-col gap-3 p-3">
          {channelExposureAvailable && (
            <>
              <div>
                <div className="text-sm font-medium text-gray-700">
                  운영 노출 정책
                </div>
                <p className="mt-1 text-xs text-gray-500">
                  active version에 즉시 적용되며 채널 어댑터를 통해 스토어에
                  반영됩니다.
                </p>
              </div>

              <div className="flex items-center justify-between gap-3">
                <div className="flex flex-col min-w-0 gap-1">
                  <Label htmlFor="product-detail-membership-price-visibility">
                    멤버십가 비공개
                  </Label>
                  <p className="text-xs text-gray-500">
                    비회원에게 멤버십가 숫자 대신 &ldquo;멤버십 회원에게 가격 공개&rdquo;를
                    표시합니다.
                  </p>
                </div>
                <BlockedReason reason={membershipPriceReason}>
                  {(blocked) => (
                    <Switch
                      {...blocked}
                      id="product-detail-membership-price-visibility"
                      checked={data.hideMembershipPriceForNonMembers ?? false}
                      onCheckedChange={
                        membershipPriceReason
                          ? undefined
                          : handleMembershipPriceVisibilityChange
                      }
                      disabled={updateMembershipPriceVisibility.isPending}
                      className="data-[state=unchecked]:border-gray-300"
                    />
                  )}
                </BlockedReason>
              </div>

              <div className="flex items-center justify-between gap-3">
                <div className="flex flex-col min-w-0 gap-1">
                  <Label htmlFor="product-detail-members-only-visibility">
                    멤버십 회원 전용 노출
                  </Label>
                  <p className="text-xs text-gray-500">
                    비회원의 상품 목록, 검색 결과, 상세 접근에서 숨깁니다.
                  </p>
                </div>
                <BlockedReason reason={membersOnlyReason}>
                  {(blocked) => (
                    <Switch
                      {...blocked}
                      id="product-detail-members-only-visibility"
                      checked={data.isVisibleToMembersOnly ?? false}
                      onCheckedChange={
                        membersOnlyReason
                          ? undefined
                          : handleMembersOnlyVisibilityChange
                      }
                      disabled={updateMembersOnlyVisibility.isPending}
                      className="data-[state=unchecked]:border-gray-300"
                    />
                  )}
                </BlockedReason>
              </div>

              <div className="flex items-center justify-between gap-3">
                <div className="flex flex-col min-w-0 gap-1">
                  <Label htmlFor="product-detail-requires-membership">
                    멤버십 전용 구매
                  </Label>
                  <p className="text-xs text-gray-500">
                    멤버십 회원만 구매할 수 있습니다. 비회원과 일반회원에게는 품절로
                    표시됩니다. 상품 노출은 제한되지 않습니다.
                  </p>
                </div>
                <BlockedReason reason={requiresMembershipReason}>
                  {(blocked) => (
                    <Switch
                      {...blocked}
                      id="product-detail-requires-membership"
                      checked={data.requiresMembership ?? false}
                      onCheckedChange={
                        requiresMembershipReason
                          ? undefined
                          : handleRequiresMembershipChange
                      }
                      disabled={updateRequiresMembership.isPending}
                      className="data-[state=unchecked]:border-gray-300"
                    />
                  )}
                </BlockedReason>
              </div>
            </>
          )}

          {shippingAvailable && (
            <ShippingInfoBlock
              value={data.shippingGroupCode ?? ''}
              onChange={handleShippingGroupChange}
              groups={shippingGroups}
              disabled={updateShippingGroup.isPending}
              blockedReason={shippingGroupReason}
              digital={data.fulfillmentKind === 'digital'}
            />
          )}

          <div className="flex items-center justify-between gap-3">
            <div className="flex flex-col min-w-0 gap-1">
              <Label htmlFor="product-detail-overseas">해외직구</Label>
              <p className="text-xs text-gray-500">
                해외 배송 상품일 시 체크해주세요. 체크 시 주문 단계에서
                개인통관고유부호 입력이 필수가 됩니다.
              </p>
            </div>
            <BlockedReason reason={overseasReason}>
              {(blocked) => (
                <Switch
                  {...blocked}
                  id="product-detail-overseas"
                  checked={data.isOverseas ?? false}
                  onCheckedChange={overseasReason ? undefined : handleOverseasChange}
                  disabled={updateOverseas.isPending}
                  className="data-[state=unchecked]:border-gray-300"
                />
              )}
            </BlockedReason>
          </div>
        </div>
      </div>
      {canEdit && (
        <ProductBasicInformationEditDrawer
          masterId={masterId}
          detail={data}
          open={editOpen}
          onOpenChange={setEditOpen}
        />
      )}
    </>
  );
}

export function ProductDetailGeneral({ masterId, versionId }: Props) {
  return (
    <Container>
      <CardErrorBoundary>
        <Suspense
          fallback={
            <>
              <Header title="기본 정보" />
              <div className="flex justify-center p-4">
                <Spinner />
              </div>
            </>
          }
        >
          <ProductDetailGeneralContent
            masterId={masterId}
            versionId={versionId}
          />
        </Suspense>
      </CardErrorBoundary>
    </Container>
  );
}
