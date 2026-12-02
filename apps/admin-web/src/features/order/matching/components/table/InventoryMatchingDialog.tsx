'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { toast } from 'sonner';
import { Button } from '@/components/common';
import {
  FormField,
  FormInput,
  FormNumberInput,
  FormSelect,
  FormLayout,
} from '@/components/common';
import { OrderLineDto } from '@/lib/types/dto/orders';
import type { MatchingLinkInputDto } from '@/lib/types/dto/matching';
import {
  useChangeMatchingStrategy,
  useResolveMatching,
} from '@/lib/services/matching';
import { useDeliveryProfiles } from '@/lib/services/inventory';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { useVariant, useMaster } from '@/lib/services/products';
import {
  useSuppliers,
  useCreateSupplier,
  useHolders,
  useHolderSearch,
  useCreateHolder,
} from '@/lib/services/inventory';
import { Trash2, ArrowRight, X, Loader2, Plus } from 'lucide-react';
import { cn } from '@/lib/utils/cn';
import {
  PickedSkuList,
  SkuSearchPanel,
} from '../../../line-composition/components/sku-composition-picker';
import {
  addPicked,
  removePicked,
  setPickedQuantity,
  type PickedSku,
} from '../../../line-composition/picked-skus';
import { SearchDialog } from './SearchDialog';
import { usePermissionCheck } from '@/hooks/use-permission';
import {
  buildMatchingLinks,
  normalizeQuantity,
  BUILD_FAILURE_MESSAGES,
  type AutoTabOptionRow,
  type AutoTabState,
} from '../../lib/build-matching-links';
import {
  shouldChangeStrategyForVoid,
  pickDefaultTab,
} from '../../lib/matching-save-route';
import {
  MATCHING_STOCK_POLICY,
  useSaveSkuComposition,
} from '../../lib/use-save-sku-composition';

interface InventoryMatchingDialogProps {
  isOpen: boolean;
  onClose: () => void;
  line: OrderLineDto | null;
  onSaved?: (variantId: string) => void;
}

/** SKU 구성 매칭 다이얼로그 (자동/수동/비매칭) */
export function InventoryMatchingDialog({
  isOpen,
  onClose,
  line,
  onSaved,
}: InventoryMatchingDialogProps) {
  const resolveMatching = useResolveMatching();
  const saveComposition = useSaveSkuComposition();
  const changeMatchingStrategy = useChangeMatchingStrategy();

  const [activeTab, setActiveTab] = useState<'auto' | 'manual' | 'none'>(
    'auto'
  );
  const [showNotice, setShowNotice] = useState(true);

  // 검색 다이얼로그 상태
  const [showSupplierSearch, setShowSupplierSearch] = useState(false);
  const [showHolderSearch, setShowHolderSearch] = useState(false);

  // 자동 매칭 상태
  const [businessProductName, setBusinessProductName] = useState('');
  const [supplierId, setSupplierId] = useState('');
  const [holderId, setHolderId] = useState('');
  const [deliveryProfileId, setDeliveryProfileId] = useState('');
  const [importDeclarationNumber, setImportDeclarationNumber] = useState('');
  const [optionKey, setOptionKey] = useState('');
  const [productDescription, setProductDescription] = useState('');
  const [moq, setMoq] = useState('');
  const [memo2, setMemo2] = useState('');
  const [memo3, setMemo3] = useState('');

  const [optionRows, setOptionRows] = useState<AutoTabOptionRow[]>([
    { id: crypto.randomUUID(), name: '', quantity: 1 },
    { id: crypto.randomUUID(), name: '', quantity: 1 },
    { id: crypto.randomUUID(), name: '', quantity: 1 },
    { id: crypto.randomUUID(), name: '', quantity: 1 },
  ]);

  /** auto 탭 상태 — isFormValid 와 onSave 가 이 하나로 buildMatchingLinks 를 부른다. */
  const autoTabState: AutoTabState = {
    holderId,
    supplierId,
    deliveryProfileId,
    businessProductName,
    importDeclarationNumber,
    optionKey,
    productDescription,
    moq,
    memo2,
    memo3,
    optionRows,
  };

  // 필수 필드 검증
  const isFormValid = () => {
    if (!line?.matchingId) return false; // matchingId 없으면 저장 불가
    if (activeTab === 'auto') {
      return buildMatchingLinks(autoTabState).ok;
    }
    if (activeTab === 'manual') {
      return linkedSkus.length > 0;
    }
    return true; // none 탭
  };

  // 수동 매칭 상태
  const [linkedSkus, setLinkedSkus] = useState<PickedSku[]>([]);
  const [skuSearch, setSkuSearch] = useState('');

  // 검색 상태
  const [supplierSearch, setSupplierSearch] = useState('');
  const [holderSearch, setHolderSearch] = useState('');

  // API hooks
  const { data: suppliersResponse } = useSuppliers({
    search: supplierSearch || undefined,
    limit: 50,
  });
  const searchingSuppliers = false;
  const supplierSearchResults = suppliersResponse;
  const { data: holdersResponse } = useHolders();
  const {
    data: deliveryProfiles = [],
    isLoading: deliveryProfilesLoading,
    isError: deliveryProfilesError,
  } = useDeliveryProfiles();
  const { data: holderSearchResults, isLoading: searchingHolders } =
    useHolderSearch(holderSearch);

  // API 응답에서 실제 데이터 추출
  const suppliers = suppliersResponse?.data || [];
  const holders = holdersResponse?.data || [];

  const createSupplier = useCreateSupplier();
  const createHolder = useCreateHolder();
  const { canRun } = usePermissionCheck();

  // 판매 상품 정보 조회
  const { data: variant } = useVariant(line?.variantId || '');
  const { data: master } = useMaster(variant?.masterId || '');

  /** Effect 1 — line이 바뀔 때 전체 리셋 (line 기반 기본값) */
  useEffect(() => {
    if (!line) return;

    const baseName = line.productName || '';

    setBusinessProductName(baseName);
    setSupplierId('');
    setHolderId('');
    setDeliveryProfileId('');
    setImportDeclarationNumber('');
    setOptionKey('');
    setProductDescription('');
    setMoq('');
    setMemo2('');
    setMemo3('');
    setOptionRows([
      { id: crypto.randomUUID(), name: baseName, quantity: 1 },
      { id: crypto.randomUUID(), name: '', quantity: 1 },
      { id: crypto.randomUUID(), name: '', quantity: 1 },
      { id: crypto.randomUUID(), name: '', quantity: 1 },
    ]);
    setActiveTab(pickDefaultTab(line.matchingStatus));
    setLinkedSkus(
      line.matchedSkus.map((sku) => ({
        skuId: sku.skuId,
        skuName: sku.skuName,
        quantity: sku.quantity,
      }))
    );
    setSkuSearch(baseName); // 수동 탭 검색 프리필
    setShowNotice(true);
  }, [line?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  /** Effect 2 — PIM 데이터 로드 완료 시 프리필 업데이트 */
  useEffect(() => {
    if (!line || (!variant && !master)) return;

    // optionKey 값들을 조합해 옵션 라벨 생성 (e.g. { 색상: "레드", 사이즈: "L" } → "레드 / L")
    const optionLabel =
      variant?.optionKey && Object.keys(variant.optionKey).length > 0
        ? Object.values(variant.optionKey).join(' / ')
        : null;

    const masterName = master?.name || null;

    // 사입상품명 = 마스터명 (옵션 제외 상품 기본명)
    if (masterName) {
      setBusinessProductName(masterName);
      // 수동 탭 검색: 마스터명으로 (옵션 포함 전체명보다 마스터명이 더 넓은 검색)
      setSkuSearch(masterName);
    }

    // 옵션 첫 번째 행 = 옵션 라벨 (없으면 마스터명)
    const firstRowName = optionLabel || masterName || '';
    if (firstRowName) {
      setOptionRows((prev) => {
        const next = [...prev];
        if (next[0]) next[0] = { ...next[0], name: firstRowName };
        return next;
      });
    }
  }, [variant?.id, master?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const isSaving =
    resolveMatching.isPending ||
    saveComposition.isPending ||
    changeMatchingStrategy.isPending;

  // 수동 탭 판매 상품 카드용 표시명
  const sellingProductName = master?.name || line?.productName || '상품명 없음';
  // optionKey → 사람이 읽기 좋은 라벨
  const sellingProductOption =
    variant?.optionKey && Object.keys(variant.optionKey).length > 0
      ? Object.entries(variant.optionKey)
          .map(([k, v]) => `${k}: ${v}`)
          .join(', ')
      : variant?.name && master?.name && variant.name !== master.name
        ? variant.name.replace(master.name, '').replace(/^[\s\-]+/, '')
        : '';

  /** 수동 매칭 - SKU 추가 */
  const handleAddSku = (sku: { id: string; name: string }) => {
    const result = addPicked(linkedSkus, sku);
    if (result.ok) setLinkedSkus(result.list);
    else toast.error('이미 매칭된 재고상품입니다.');
  };

  /** 수동 매칭 - SKU 제거 */
  const handleRemoveSku = (skuId: string) =>
    setLinkedSkus(removePicked(linkedSkus, skuId));

  /** 수동 매칭 - 수량 업데이트 */
  const handleUpdateQuantity = (skuId: string, value: number) =>
    setLinkedSkus(setPickedQuantity(linkedSkus, skuId, value));

  /** 자동 매칭 - 옵션 행 업데이트 */
  const updateOptionName = (id: string, name: string) =>
    setOptionRows((rows) =>
      rows.map((r) => (r.id === id ? { ...r, name } : r))
    );

  const updateOptionQuantity = (id: string, quantity: number) =>
    setOptionRows((rows) =>
      rows.map((r) =>
        r.id === id ? { ...r, quantity: normalizeQuantity(quantity) } : r
      )
    );

  // 검색 다이얼로그 핸들러들
  const handleSupplierSearch = (query: string) => {
    setSupplierSearch(query);
  };

  const handleSupplierSelect = (supplier: any) => {
    setSupplierId(supplier.id);
    setSupplierSearch(supplier.name);
  };

  const handleSupplierCreate = async (data: any) => {
    try {
      const newSupplier = await createSupplier.mutateAsync({ name: data.name });
      setSupplierId(newSupplier.id);
      setSupplierSearch(newSupplier.name);
      toast.success('공급처가 성공적으로 생성되었습니다.');
    } catch (error) {
      console.error('공급처 생성 실패:', error);
      toast.error('공급처 생성에 실패했습니다. 다시 시도해주세요.');
    }
  };

  const handleHolderSearch = (query: string) => {
    // 검색 로직은 이미 useHolderSearch 훅에서 처리됨
  };

  const handleHolderSelect = (holder: any) => {
    setHolderId(holder.id);
    setHolderSearch(holder.name);
  };

  const handleHolderCreate = async (data: any) => {
    try {
      const newHolder = await createHolder.mutateAsync({
        name: data.name,
        isOurAsset: data.isOurAsset || false,
      });
      setHolderId(newHolder.id);
      setHolderSearch(newHolder.name);
      toast.success('재고소유가 성공적으로 생성되었습니다.');
    } catch (error) {
      console.error('재고소유 생성 실패:', error);
      toast.error('재고소유 생성에 실패했습니다. 다시 시도해주세요.');
    }
  };

  /** 저장 */
  const onSave = async () => {
    if (!line) return;
    if (!line.matchingId) {
      toast.error(
        '상품 매칭 정보가 없어 저장할 수 없습니다. 이 주문만 구성을 사용해 주세요.'
      );
      return;
    }
    const matchingId = line.matchingId;

    try {
      const saveSkuComposition = (links: MatchingLinkInputDto[]) =>
        saveComposition.save({ ...line, matchingId }, links);

      if (activeTab === 'auto') {
        // 새 재고상품을 만들고 이 판매상품에 링크한다 — 한 트랜잭션, 한 호출.
        const built = buildMatchingLinks(autoTabState);

        if (!built.ok) {
          toast.error(BUILD_FAILURE_MESSAGES[built.reason]);
          return;
        }

        await saveSkuComposition(built.links);
      } else if (activeTab === 'manual') {
        if (linkedSkus.length === 0) {
          toast.error('최소 1개 이상의 재고를 연결해주세요.');
          return;
        }

        await saveSkuComposition(
          linkedSkus.map((s) => ({ skuId: s.skuId, quantity: s.quantity }))
        );
      } else if (activeTab === 'none') {
        if (shouldChangeStrategyForVoid(line.matchingStatus)) {
          await changeMatchingStrategy.mutateAsync({
            id: matchingId,
            data: { strategy: 'void' },
          });
          toast.success('재고상품 비매칭으로 저장했습니다.');
          onClose();
          return;
        }

        await resolveMatching.mutateAsync({
          id: matchingId,
          data: {
            ignore: false,
            resolveAsVoid: true,
            strategy: 'void',
            stockPolicy: MATCHING_STOCK_POLICY,
            isGift: false,
          },
        });
      }

      toast.success('상품매칭을 저장했습니다.');
      // 비매칭 저장은 기존 출고에 적용할 구성이 없다
      if (activeTab !== 'none') onSaved?.(line.variantId);
      onClose();
    } catch (e) {
      console.error('상품등록/매칭 저장 실패:', e);
      toast.error('상품등록/매칭 저장에 실패했습니다. 다시 시도해주세요.');
    }
  };

  if (!line) return null;

  return (
    <Dialog open={isOpen} onOpenChange={onClose}>
      <DialogContent className="max-w-5xl max-h-[90vh] p-0 flex flex-col">
        <DialogHeader className="px-6 py-4 border-b shrink-0">
          <DialogTitle>SKU 구성 매칭</DialogTitle>
        </DialogHeader>

        {/* 매칭 대상 상품 정보 */}
        <div className="px-6 py-3 bg-gray-50 border-b shrink-0 flex items-center gap-3">
          <div className="text-xs text-gray-500 shrink-0">매칭 대상</div>
          <div className="flex items-center gap-2 min-w-0">
            <span className="text-sm font-medium text-gray-900 truncate">
              {sellingProductName}
            </span>
            {sellingProductOption && (
              <span className="text-xs text-gray-500 bg-white border border-gray-200 rounded px-2 py-0.5 shrink-0">
                {sellingProductOption}
              </span>
            )}
          </div>
          <div className="ml-auto shrink-0 text-xs text-gray-400">
            수량 {line.quantity}개
          </div>
        </div>

        {/* 상품 매칭 정보가 없으면 어느 탭에서도 저장할 수 없다. 선택 전에 이유를 알린다. */}
        {!line.matchingId && (
          <div className="mx-6 mt-3 shrink-0 rounded-md border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
            상품 매칭 정보가 없어 이 창에서는 저장할 수 없습니다. 이 주문의 출고
            구성만 정하려면 창을 닫고 주문 줄의 「이 주문만」을 사용하세요. 같은
            상품에 계속 적용하려면 상품 매칭 정보를 복구한 뒤 다시 열어 주세요.
          </div>
        )}

        {/* 탭 네비게이션 */}
        <div className="flex shrink-0 overflow-x-auto border-b px-0">
          <button
            onClick={() => setActiveTab('auto')}
            className={cn(
              'shrink-0 whitespace-nowrap border-b-2 px-6 py-3 text-sm font-medium transition-colors',
              activeTab === 'auto'
                ? 'text-white bg-orange-500 border-orange-500'
                : 'text-gray-600 bg-gray-100 hover:bg-gray-200 border-transparent'
            )}
          >
            자동 SKU 구성 매칭
          </button>
          <button
            onClick={() => setActiveTab('manual')}
            className={cn(
              'shrink-0 whitespace-nowrap border-b-2 px-6 py-3 text-sm font-medium transition-colors',
              activeTab === 'manual'
                ? 'text-white bg-orange-500 border-orange-500'
                : 'text-gray-600 bg-gray-100 hover:bg-gray-200 border-transparent'
            )}
          >
            수동 SKU 구성 매칭
          </button>
          <button
            onClick={() => setActiveTab('none')}
            className={cn(
              'shrink-0 whitespace-nowrap border-b-2 px-6 py-3 text-sm font-medium transition-colors',
              activeTab === 'none'
                ? 'text-white bg-orange-500 border-orange-500'
                : 'text-gray-600 bg-gray-100 hover:bg-gray-200 border-transparent'
            )}
          >
            재고상품 비매칭
          </button>
        </div>

        {/* 컨텐츠 영역 */}
        <div className="flex-1 min-h-0 overflow-y-auto px-6">
          {/* ─────────── 자동 매칭 ─────────── */}
          {activeTab === 'auto' && (
            <div className="space-y-6 py-6">
              {/* 안내 박스 */}
              <div className="rounded-md border p-3 bg-orange-50 text-[13px] leading-5">
                <div className="font-medium mb-1">
                  1. 자동 SKU 구성 매칭 : 재고가 생성된 적이 없는 모든 재고 관리
                  상품
                </div>
                <div>
                  자동으로 재고파악 시 예상 상품으로 재고파악이 자동으로
                  매칭됩니다.
                </div>

                <div className="font-medium mt-2 mb-1">
                  2. 수동 SKU 구성 매칭 : 세트, 묶음한 상품 등 재고가 1:1 이
                  아닌 상품, 또는 기존에 재고가 있는 상품
                </div>
                <div>
                  수동 SKU 구성 매칭 선택 후 [상품명-재고명] 1:1 확인 후
                  지정하세요.
                </div>

                <div className="font-medium mt-2 mb-1">
                  3. 재고상품 비매칭 : SKU 구성 매칭을 만들지 않는 상품매칭 전략
                </div>
                <div>
                  이 판매상품 variant를 재고상품과 연결하지 않을 때
                  선택해주세요.
                </div>
              </div>

              {/* 입력 폼 */}
              <FormLayout columns={2} gap="md">
                <FormField label="사입상품명">
                  <FormInput
                    value={businessProductName}
                    onChange={(e) => setBusinessProductName(e.target.value)}
                    placeholder="상품명을 입력하세요"
                  />
                </FormField>

                <FormField label="공급처(발주처)" required>
                  <div className="flex gap-2">
                    <div className="min-w-0 flex-1">
                      <FormSelect
                        options={
                          suppliers?.map((s: any) => ({
                            value: s.id,
                            label: s.name,
                          })) || []
                        }
                        value={supplierId}
                        onValueChange={setSupplierId}
                        placeholder="공급처 선택"
                      />
                    </div>
                    <Button
                      variant="secondary"
                      size="sm"
                      className="shrink-0 whitespace-nowrap"
                      onClick={() => setShowSupplierSearch(true)}
                    >
                      검색
                    </Button>
                    <Button
                      variant="secondary"
                      size="sm"
                      className="shrink-0 whitespace-nowrap"
                      onClick={() => setShowSupplierSearch(true)}
                    >
                      신규 등록
                    </Button>
                  </div>
                </FormField>

                <FormField label="재고소유" required>
                  <div className="flex gap-2">
                    <div className="min-w-0 flex-1">
                      <FormSelect
                        options={
                          holders?.map((h: any) => ({
                            value: h.id,
                            label: h.name,
                          })) || []
                        }
                        value={holderId}
                        onValueChange={setHolderId}
                        placeholder="재고소유 선택"
                      />
                    </div>
                    <Button
                      variant="secondary"
                      size="sm"
                      className="shrink-0 whitespace-nowrap"
                      onClick={() => setShowHolderSearch(true)}
                    >
                      검색
                    </Button>
                    <Button
                      variant="secondary"
                      size="sm"
                      className="shrink-0 whitespace-nowrap"
                      onClick={() => setShowHolderSearch(true)}
                    >
                      신규 등록
                    </Button>
                  </div>
                </FormField>

                <FormField label="배송 프로필" required>
                  {deliveryProfilesLoading ? (
                    <p className="text-sm text-muted-foreground">
                      불러오는 중…
                    </p>
                  ) : deliveryProfilesError ? (
                    <p className="text-sm text-destructive">
                      배송 프로필을 불러오지 못했습니다.
                    </p>
                  ) : deliveryProfiles.length === 0 ? (
                    <p className="text-sm text-destructive">
                      배송 프로필이 없습니다 —{' '}
                      <Link
                        href="/inventory/delivery-profiles"
                        className="underline"
                        target="_blank"
                      >
                        먼저 등록하세요
                      </Link>
                      .
                    </p>
                  ) : (
                    <FormSelect
                      options={deliveryProfiles.map((p) => ({
                        value: p.id,
                        label: p.name,
                      }))}
                      value={deliveryProfileId}
                      onValueChange={setDeliveryProfileId}
                      placeholder="배송 프로필 선택"
                    />
                  )}
                </FormField>

                <FormField label="수입신고필증">
                  <div className="flex gap-2">
                    <FormInput
                      value={importDeclarationNumber}
                      onChange={(e) =>
                        setImportDeclarationNumber(e.target.value)
                      }
                      className="flex-1"
                      placeholder="수입신고필증 번호"
                    />
                    <Button variant="outline" size="sm">
                      검색
                    </Button>
                  </div>
                </FormField>

                <FormField label="옵션성세명정">
                  <FormInput
                    value={optionKey}
                    onChange={(e) => setOptionKey(e.target.value)}
                    placeholder="옵션 상세 명칭"
                  />
                </FormField>
              </FormLayout>

              {/* 옵션 테이블 */}
              <div>
                <div className="text-sm font-medium mb-2">옵션 정보</div>
                <div className="border rounded">
                  <table className="w-full">
                    <thead className="bg-gray-50 border-b">
                      <tr>
                        <th className="px-4 py-2 text-left text-xs font-medium w-16">
                          번호
                        </th>
                        <th className="px-4 py-2 text-left text-xs font-medium">
                          옵션상세명칭
                        </th>
                        <th className="px-4 py-2 text-right text-xs font-medium w-32">
                          수량
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {optionRows.map((row, idx) => (
                        <tr key={row.id} className="border-b last:border-0">
                          <td className="px-4 py-2 text-center text-sm">
                            {idx + 1}
                          </td>
                          <td className="px-4 py-2">
                            <FormInput
                              value={row.name}
                              onChange={(e) =>
                                updateOptionName(row.id, e.target.value)
                              }
                              placeholder="옵션명을 입력하세요"
                            />
                          </td>
                          <td className="px-4 py-2">
                            <FormNumberInput
                              value={String(row.quantity)}
                              onChange={(e) =>
                                updateOptionQuantity(
                                  row.id,
                                  Number(e.target.value)
                                )
                              }
                              suffix="개"
                              className="text-right"
                            />
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* 추가 필드 */}
              <FormField label="상품설명">
                <FormInput
                  value={productDescription}
                  onChange={(e) => setProductDescription(e.target.value)}
                  placeholder="상품 설명을 입력하세요"
                />
              </FormField>

              <FormField label="MOQ">
                <FormInput
                  value={moq}
                  onChange={(e) => setMoq(e.target.value)}
                  placeholder="최소 주문 수량"
                />
              </FormField>

              <FormField label="메모2">
                <FormInput
                  value={memo2}
                  onChange={(e) => setMemo2(e.target.value)}
                  placeholder="메모를 입력하세요"
                />
              </FormField>

              <FormField label="메모3">
                <FormInput
                  value={memo3}
                  onChange={(e) => setMemo3(e.target.value)}
                  placeholder="메모를 입력하세요"
                />
              </FormField>
            </div>
          )}

          {/* ─────────── 수동 매칭 ─────────── */}
          {activeTab === 'manual' && (
            <div className="space-y-6 py-6">
              {/* 안내 메시지 */}
              {showNotice && (
                <div className="bg-red-50 border border-red-200 rounded-md p-4 relative">
                  <button
                    onClick={() => setShowNotice(false)}
                    className="absolute top-2 right-2 text-red-600 hover:text-red-800"
                  >
                    <X className="w-4 h-4" />
                  </button>
                  <div className="font-medium text-red-800 mb-2 text-sm">
                    필수 안내 (클릭하여 닫기)
                  </div>
                  <ul className="text-[13px] text-red-700 space-y-1">
                    <li>• 매칭 오류 시 출고·정산이 지연될 수 있습니다.</li>
                    <li>• 상품명-재고명 1:1 확인 후 저장하세요.</li>
                    <li>
                      • 잘못 저장했을 때 [매칭수정] 기능을 활용할 수 있습니다.
                    </li>
                  </ul>
                </div>
              )}

              {/* 판매 상품 & 현재 매칭된 재고 상품 */}
              <div className="grid grid-cols-5 gap-4 items-start">
                {/* 판매 상품 (좌) */}
                <div className="col-span-2">
                  <h3 className="text-sm font-medium text-gray-700 mb-3">
                    판매 상품
                  </h3>
                  <div className="space-y-2">
                    <div className="bg-gray-50 border rounded-lg p-3">
                      <div className="text-sm font-medium">
                        {sellingProductName}
                      </div>
                      {sellingProductOption && (
                        <div className="text-xs text-gray-500 mt-1">
                          옵션: {sellingProductOption}
                        </div>
                      )}
                      <div className="flex justify-end mt-2">
                        <Button
                          size="sm"
                          variant="outline"
                          className="h-6 w-6 p-0 rounded-full"
                        >
                          <ArrowRight className="w-3 h-3" />
                        </Button>
                      </div>
                    </div>
                  </div>
                </div>

                {/* 화살표 */}
                <div className="flex items-center justify-center pt-8">
                  <ArrowRight className="w-6 h-6 text-gray-400" />
                </div>

                {/* 현재 매칭된 재고 상품 (우) */}
                <div className="col-span-2">
                  <h3 className="text-sm font-medium text-gray-700 mb-3">
                    현재 매칭된 재고상품
                  </h3>
                  <div className="[&_.truncate]:whitespace-normal [&_.truncate]:break-words">
                    <PickedSkuList
                      value={linkedSkus}
                      onRemove={handleRemoveSku}
                      onQuantityChange={handleUpdateQuantity}
                    />
                  </div>
                </div>
              </div>

              {/* 재고상품 검색 */}
              <div>
                <div className="flex items-center justify-between mb-3">
                  <h3 className="text-sm font-medium text-gray-700">
                    재고상품 검색
                  </h3>
                  <div className="flex gap-2">
                    <Button
                      size="sm"
                      variant="outline"
                      className="text-xs px-3 py-1 h-7"
                    >
                      젤로젤로 필요오프 베이스젤
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      className="text-xs px-3 py-1 h-7"
                    >
                      젤로젤로 우드스틱
                    </Button>
                  </div>
                </div>

                {line.matchingId && (
                  <div className="[&>div>div:first-child]:flex-wrap [&>div>div:first-child>div:nth-child(2)]:min-w-[220px] [&>div>div:last-child>div:last-child]:hidden">
                    <SkuSearchPanel
                      query={skuSearch}
                      onQueryChange={setSkuSearch}
                      suggestedQuery={sellingProductName}
                      picked={linkedSkus}
                      onAdd={handleAddSku}
                    />
                  </div>
                )}
              </div>
            </div>
          )}

          {/* ─────────── 재고상품 비매칭 ─────────── */}
          {activeTab === 'none' && (
            <div className="py-6">
              <div className="flex flex-col items-center justify-center py-20">
                <div className="text-center space-y-3 mb-8">
                  <div className="text-lg font-medium text-gray-700">
                    재고상품과 매칭하지 않습니다.
                  </div>
                  <div className="text-sm text-gray-500">
                    SKU 구성 매칭 없이 전략 결정 완료로 처리할 때 선택해주세요.
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Footer - 저장 버튼 */}
        <div className="border-t p-4 flex justify-center shrink-0">
          <Button
            onClick={onSave}
            className={cn(
              'whitespace-nowrap px-12 py-2',
              isFormValid()
                ? 'bg-orange-500 hover:bg-orange-600 text-white'
                : 'bg-gray-300 text-gray-500 cursor-not-allowed'
            )}
            disabled={isSaving || !isFormValid()}
          >
            {isSaving ? (
              <Loader2 className="mr-2 h-4 w-4 animate-spin" />
            ) : null}
            {activeTab === 'auto'
              ? '자동 매칭 저장'
              : activeTab === 'manual'
                ? '수동 매칭 저장'
                : '비매칭 저장'}
          </Button>
        </div>

        {/* 검색 다이얼로그들 */}
        <SearchDialog
          isOpen={showSupplierSearch}
          onClose={() => setShowSupplierSearch(false)}
          type="supplier"
          onSelect={handleSupplierSelect}
          onCreate={
            canRun(useCreateSupplier) ? handleSupplierCreate : undefined
          }
          searchResults={supplierSearchResults?.data || []}
          isLoading={searchingSuppliers}
          onSearch={handleSupplierSearch}
        />

        <SearchDialog
          isOpen={showHolderSearch}
          onClose={() => setShowHolderSearch(false)}
          type="holder"
          onSelect={handleHolderSelect}
          onCreate={canRun(useCreateHolder) ? handleHolderCreate : undefined}
          searchResults={holderSearchResults?.data || []}
          isLoading={searchingHolders}
          onSearch={handleHolderSearch}
        />
      </DialogContent>
    </Dialog>
  );
}
