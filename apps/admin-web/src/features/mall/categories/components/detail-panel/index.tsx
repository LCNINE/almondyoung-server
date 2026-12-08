'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import {
  ExternalLink,
  Image as ImageIcon,
  Loader2,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { Can } from '@/components/auth/can';
import { PermissionReadOnly } from '@/components/auth/permission-read-only';
import { usePermissionReadOnly } from '@/components/auth/permission-read-only-context';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import {
  CATEGORY_IMAGE_CONTEXT_ID,
  uploadFileToFileService,
} from '@/lib/api/domains/files/upload.client';
import {
  useCreateCategory,
  useUpdateCategory,
} from '@/lib/services/products/mutations';
import { toast } from 'sonner';
import { useCategoryDetail } from '../../hooks/use-category-detail';
import type { SelectionMode } from '../../hooks/use-category-selection';
import type { CategoryDefaultSort } from '@/lib/types/dto/products';

interface Props {
  mode: SelectionMode;
  /** 브랜드관 자손 편집/생성 중 — 스토어프론트 노출 안내와 브랜드 스위치를 띄운다 */
  isBrandCategory?: boolean;
  /** 선택된 노드에 자식이 있는가 — 브랜드 스위치 기본값 추정(리프면 브랜드)에 사용 */
  selectedHasChildren?: boolean;
  onAfterCreate: (newId: string) => void;
  onAfterDelete: () => void;
  onDirtyChange: (dirty: boolean) => void;
  /** 넘기지 않으면 삭제 버튼을 그리지 않는다(권한 없음). */
  onRequestDelete?: (id: string) => void;
}

interface FormState {
  name: string;
  slug: string;
  description: string;
  sortOrder: number;
  isActive: boolean;
  isVisibleToMembersOnly: boolean;
  isBrand: boolean;
  defaultSort: 'default' | CategoryDefaultSort;
  imageUrl: string; // file-service fileId (없으면 '')
}

const EMPTY: FormState = {
  name: '',
  slug: '',
  description: '',
  sortOrder: 0,
  isActive: true,
  isVisibleToMembersOnly: false,
  isBrand: false,
  defaultSort: 'default',
  imageUrl: '',
};

export function CategoryDetailPanel({
  mode,
  isBrandCategory = false,
  selectedHasChildren = false,
  onAfterCreate,
  onDirtyChange,
  onRequestDelete,
}: Props) {
  if (mode.kind === 'none') return <EmptyState />;
  if (mode.kind === 'create') {
    return (
      <CreateForm
        parentId={mode.parentId}
        isBrandCategory={isBrandCategory}
        onAfterCreate={onAfterCreate}
        onDirtyChange={onDirtyChange}
      />
    );
  }
  return (
    <EditForm
      key={mode.id}
      categoryId={mode.id}
      isBrandCategory={isBrandCategory}
      hasChildren={selectedHasChildren}
      onDirtyChange={onDirtyChange}
      onRequestDelete={onRequestDelete}
    />
  );
}

function EmptyState() {
  return (
    <div className="flex flex-col items-center justify-center h-full gap-2 p-6 text-sm text-center text-muted-foreground">
      <p>좌측에서 카테고리를 선택하거나</p>
      <p>새 카테고리를 추가하세요.</p>
    </div>
  );
}

function CreateForm({
  parentId,
  isBrandCategory,
  onAfterCreate,
  onDirtyChange,
}: {
  parentId: string | null;
  isBrandCategory: boolean;
  onAfterCreate: (id: string) => void;
  onDirtyChange: (dirty: boolean) => void;
}) {
  // 브랜드관 아래에 새로 만드는 카테고리는 대부분 브랜드라 기본 켬.
  const [form, setForm] = useState<FormState>(
    isBrandCategory ? { ...EMPTY, isBrand: true } : EMPTY,
  );
  const create = useCreateCategory();
  const dirty =
    form.name.trim().length > 0 ||
    form.description.length > 0 ||
    form.slug.length > 0;

  useEffect(() => onDirtyChange(dirty), [dirty, onDirtyChange]);

  const submit = async () => {
    if (!form.name.trim()) {
      toast.error('이름을 입력하세요.');
      return;
    }
    try {
      const created = await create.mutateAsync({
        name: form.name.trim(),
        slug: form.slug.trim() || undefined,
        description: form.description.trim() || undefined,
        parentId,
        sortOrder: form.sortOrder,
        imageUrl: form.imageUrl || undefined,
        ...(isBrandCategory && { isBrand: form.isBrand }),
      });
      toast.success('카테고리가 생성되었습니다.');
      onDirtyChange(false);
      onAfterCreate(created.id);
    } catch (e) {
      toast.error(extractMessage(e) ?? '생성에 실패했습니다.');
    }
  };

  return (
    <FormShell
      title={parentId ? '새 자식 카테고리' : '새 최상위 카테고리'}
      footer={
        <Button onClick={() => void submit()} disabled={create.isPending}>
          {create.isPending && (
            <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" />
          )}
          생성
        </Button>
      }
    >
      <FormFields
        value={form}
        onChange={setForm}
        disableActiveToggle
        isBrandCategory={isBrandCategory}
      />
    </FormShell>
  );
}

function EditForm({
  categoryId,
  isBrandCategory,
  hasChildren,
  onDirtyChange,
  onRequestDelete,
}: {
  categoryId: string;
  isBrandCategory: boolean;
  hasChildren: boolean;
  onDirtyChange: (dirty: boolean) => void;
  onRequestDelete?: (id: string) => void;
}) {
  const detail = useCategoryDetail(categoryId);
  const update = useUpdateCategory();

  const initial = useMemo<FormState>(
    () =>
      detail.data
        ? {
            name: detail.data.name ?? '',
            slug: detail.data.slug ?? '',
            description: detail.data.description ?? '',
            sortOrder: detail.data.sortOrder ?? 0,
            isActive: detail.data.isActive,
            isVisibleToMembersOnly: detail.data.isVisibleToMembersOnly ?? false,
            defaultSort: detail.data.defaultSort ?? 'default',
            // 플래그 미지정 카테고리는 스토어프론트 폴백 추정(로고 있거나 리프면 브랜드)과
            // 같은 값을 기본으로 보여준다 — 스위치가 실제 노출 동작과 일치하도록.
            isBrand:
              detail.data.isBrand ?? (!!detail.data.thumbnail || !hasChildren),
            imageUrl: detail.data.thumbnail ?? '',
          }
        : EMPTY,
    [detail.data, hasChildren]
  );

  const [form, setForm] = useState<FormState>(EMPTY);
  useEffect(() => setForm(initial), [initial]);

  const dirty = useMemo(
    () =>
      form.name !== initial.name ||
      form.slug !== initial.slug ||
      form.description !== initial.description ||
      form.sortOrder !== initial.sortOrder ||
      form.isActive !== initial.isActive ||
      form.isVisibleToMembersOnly !== initial.isVisibleToMembersOnly ||
      form.isBrand !== initial.isBrand ||
      form.defaultSort !== initial.defaultSort ||
      form.imageUrl !== initial.imageUrl,
    [form, initial]
  );

  useEffect(() => onDirtyChange(dirty), [dirty, onDirtyChange]);

  const submit = async () => {
    if (!form.name.trim()) {
      toast.error('이름은 비울 수 없습니다.');
      return;
    }
    try {
      await update.mutateAsync({
        id: categoryId,
        data: {
          name: form.name.trim(),
          slug: form.slug.trim() || undefined,
          description: form.description.trim() || undefined,
          sortOrder: form.sortOrder,
          isActive: form.isActive,
          isVisibleToMembersOnly: form.isVisibleToMembersOnly,
          ...(isBrandCategory && { isBrand: form.isBrand }),
          ...(form.defaultSort !== initial.defaultSort && {
            defaultSort: form.defaultSort === 'default' ? null : form.defaultSort,
          }),
          imageUrl: form.imageUrl, // 빈 문자열이면 이미지 제거
        },
      });
      toast.success('저장되었습니다.');
      onDirtyChange(false);
    } catch (e) {
      toast.error(extractMessage(e) ?? '저장에 실패했습니다.');
    }
  };

  if (detail.isLoading || !detail.data) {
    return (
      <div className="flex items-center justify-center h-full text-sm text-muted-foreground">
        <Loader2 className="w-4 h-4 mr-2 animate-spin" /> 불러오는 중
      </div>
    );
  }

  const directCount = detail.data.productCount;
  const totalCount = detail.data.totalProductCount;

  return (
    <FormShell
      title={initial.name || '카테고리'}
      footer={
        <div className="flex items-center justify-between">
          {onRequestDelete ? (
            <Button
              variant="ghost"
              size="sm"
              className="text-destructive hover:text-destructive"
              onClick={() => onRequestDelete(categoryId)}
            >
              <Trash2 className="mr-1 h-3.5 w-3.5" />
              삭제
            </Button>
          ) : (
            <span />
          )}
          <Can run={useUpdateCategory}>
          <div className="flex gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={() => setForm(initial)}
              disabled={!dirty || update.isPending}
            >
              취소
            </Button>
            <Button
              size="sm"
              onClick={() => void submit()}
              disabled={!dirty || update.isPending}
            >
              {update.isPending && (
                <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" />
              )}
              저장
            </Button>
          </div>
          </Can>
        </div>
      }
    >
      <PermissionReadOnly run={useUpdateCategory}>
        <FormFields
          value={form}
          onChange={setForm}
          isBrandCategory={isBrandCategory}
        />
      </PermissionReadOnly>

      <div className="p-3 space-y-2 text-sm border rounded-md bg-muted/30">
        <div className="flex items-center justify-between">
          <span className="text-muted-foreground">
            이 카테고리에 매핑된 상품
          </span>
          <span className="font-medium">{directCount}개</span>
        </div>
        {totalCount !== directCount && (
          <div className="flex items-center justify-between text-xs text-muted-foreground">
            <span>하위 포함</span>
            <span>{totalCount}개</span>
          </div>
        )}
        <Link
          href={`/mall/products-list?categoryId=${categoryId}`}
          className="inline-flex items-center gap-1 text-xs text-primary hover:underline"
          target="_blank"
        >
          상품 목록 보러가기
          <ExternalLink className="w-3 h-3" />
        </Link>
      </div>
    </FormShell>
  );
}

function FormShell({
  title,
  footer,
  children,
}: {
  title: string;
  footer: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <div className="flex flex-col h-full">
      <div className="px-4 py-3 border-b">
        <h2 className="text-sm font-medium truncate">{title}</h2>
      </div>
      <div className="flex-1 p-4 space-y-4 overflow-auto">{children}</div>
      <div className="p-3 border-t">{footer}</div>
    </div>
  );
}

function FormFields({
  value,
  onChange,
  disableActiveToggle,
  isBrandCategory = false,
}: {
  value: FormState;
  onChange: (next: FormState) => void;
  disableActiveToggle?: boolean;
  isBrandCategory?: boolean;
}) {
  const set = <K extends keyof FormState>(k: K, v: FormState[K]) =>
    onChange({ ...value, [k]: v });

  return (
    <div className="space-y-4">
      {isBrandCategory && (
        <div className="p-3 space-y-1 text-xs border rounded-md bg-muted/30">
          <p className="font-medium text-foreground">브랜드관 하위 카테고리</p>
          <p className="text-muted-foreground">
            브랜드로 지정한 카테고리는 스토어프론트 메인 페이지의 브랜드
            섹션에 타일로 노출됩니다. 여기 올린 대표 이미지가 브랜드 로고로,
            정렬 순서가 노출 순서로, 설명이 브랜드 페이지 상단 소개 문구로
            사용됩니다.
          </p>
        </div>
      )}

      {isBrandCategory && (
        <div className="flex items-center justify-between p-3 border rounded-md">
          <div>
            <Label htmlFor="cat-is-brand" className="text-sm">
              브랜드 카테고리
            </Label>
            <p className="mt-0.5 text-xs text-muted-foreground">
              켜면 브랜드 하나로 노출: 홈 브랜드 섹션과 브랜드관 페이지에 로고
              타일로 나오고, 클릭하면 로고·소개가 붙은 브랜드 페이지로
              이동합니다. 끄면 브랜드를 묶는 폴더(예: 래쉬브랜드관)로 노출:
              홈에서는 탭 이름이 되고, 브랜드관 페이지에서는 섹션 제목 아래에
              하위 브랜드들의 로고 타일이 나열됩니다.
            </p>
          </div>
          <Switch
            id="cat-is-brand"
            checked={value.isBrand}
            onCheckedChange={(v) => set('isBrand', v)}
          />
        </div>
      )}

      <CategoryImageField
        value={value.imageUrl}
        onChange={(v) => set('imageUrl', v)}
        isBrandCategory={isBrandCategory}
      />

      <div className="space-y-1.5">
        <Label htmlFor="cat-name">이름</Label>
        <Input
          id="cat-name"
          value={value.name}
          onChange={(e) => set('name', e.target.value)}
          placeholder="예: 식품 / 채소 / 감자"
        />
      </div>

      <div className="space-y-1.5">
        <Label htmlFor="cat-slug">슬러그</Label>
        <Input
          id="cat-slug"
          value={value.slug}
          onChange={(e) => set('slug', e.target.value)}
          placeholder="URL 에 쓰는 식별자 (선택)"
        />
      </div>

      <div className="space-y-1.5">
        <Label htmlFor="cat-desc">설명</Label>
        <Textarea
          id="cat-desc"
          value={value.description}
          onChange={(e) => set('description', e.target.value)}
          rows={3}
          placeholder={
            isBrandCategory
              ? '브랜드 소개 문구 — 브랜드 페이지 상단에 노출됩니다 (선택)'
              : '관리용 메모 또는 노출용 설명 (선택)'
          }
        />
        {isBrandCategory && (
          <p className="text-xs text-muted-foreground">
            고객에게 보이는 문구입니다. 1~2문장으로 짧게 적어주세요.
          </p>
        )}
      </div>

      <div className="space-y-1.5">
        <Label htmlFor="cat-sort">정렬 순서</Label>
        <Input
          id="cat-sort"
          type="number"
          value={value.sortOrder}
          onChange={(e) => set('sortOrder', Number(e.target.value) || 0)}
        />
        <p className="text-xs text-muted-foreground">
          {isBrandCategory
            ? '메인 페이지 브랜드 섹션과 브랜드관의 노출 순서입니다. 동일 부모 내 정렬은 좌측 트리에서 드래그로도 변경할 수 있습니다.'
            : '동일 부모 내 정렬은 좌측 트리에서 드래그로 변경할 수 있습니다.'}
        </p>
      </div>

      {!disableActiveToggle && (
        <div className="space-y-1.5">
          <Label htmlFor="cat-default-sort">상품 기본 정렬</Label>
          <Select
            value={value.defaultSort}
            onValueChange={(sort) => set('defaultSort', sort as FormState['defaultSort'])}>
            <SelectTrigger id="cat-default-sort">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="default">기본값(리뷰 많은 순)</SelectItem>
              <SelectItem value="review_count_desc">리뷰 많은 순</SelectItem>
              <SelectItem value="sales_desc">판매 많은 순</SelectItem>
              <SelectItem value="price_asc">낮은 가격 순</SelectItem>
              <SelectItem value="price_desc">높은 가격 순</SelectItem>
              <SelectItem value="created_at">최신 순</SelectItem>
            </SelectContent>
          </Select>
        </div>
      )}

      {!disableActiveToggle && (
        <div className="flex items-center justify-between p-3 border rounded-md">
          <div>
            <Label htmlFor="cat-active" className="text-sm">
              고객 노출
            </Label>
            <p className="mt-0.5 text-xs text-muted-foreground">
              끄면 트리에는 남지만 고객 메뉴에서 숨겨집니다.
            </p>
          </div>
          <Switch
            id="cat-active"
            checked={value.isActive}
            onCheckedChange={(v) => set('isActive', v)}
          />
        </div>
      )}

      {!disableActiveToggle && (
        <div className="flex items-center justify-between p-3 border rounded-md">
          <div>
            <Label htmlFor="cat-members-only" className="text-sm">
              멤버십 전용
            </Label>
            <p className="mt-0.5 text-xs text-muted-foreground">
              켜면 멤버십 회원에게만 보입니다. 미가입 고객에게는 메뉴에서 숨겨지고
              카테고리 페이지도 열리지 않습니다.
            </p>
          </div>
          <Switch
            id="cat-members-only"
            checked={value.isVisibleToMembersOnly}
            onCheckedChange={(v) => set('isVisibleToMembersOnly', v)}
          />
        </div>
      )}
    </div>
  );
}

// file-service fileId(또는 legacy 전체 URL)를 admin 프록시 공개 URL로 변환.
function categoryImageSrc(value: string): string | null {
  if (!value) return null;
  if (value.startsWith('http://') || value.startsWith('https://')) return value;
  return `/api/proxy/file/files/public/${value}`;
}

function CategoryImageField({
  value,
  onChange,
  isBrandCategory = false,
}: {
  value: string;
  onChange: (fileId: string) => void;
  isBrandCategory?: boolean;
}) {
  const [uploading, setUploading] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const readOnly = usePermissionReadOnly() !== null;

  const handleFile = async (file: File | undefined) => {
    if (!file) return;
    setUploading(true);
    try {
      const res = await uploadFileToFileService(file, {
        contextId: CATEGORY_IMAGE_CONTEXT_ID,
        isPublic: true,
      });
      onChange(res.id);
    } catch (e) {
      toast.error(extractMessage(e) ?? '이미지 업로드에 실패했습니다.');
    } finally {
      setUploading(false);
      if (inputRef.current) inputRef.current.value = '';
    }
  };

  const src = categoryImageSrc(value);

  return (
    <div className="space-y-1.5">
      <Label>{isBrandCategory ? '브랜드 로고' : '대표 이미지'}</Label>
      <div className="flex items-start gap-3">
        <div className="relative w-20 h-20 overflow-hidden border rounded-md shrink-0 bg-muted">
          {src ? (
            // 프록시 경유 임의 이미지라 next/image 대신 img 사용
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={src}
              alt="카테고리 대표 이미지"
              className="object-cover w-full h-full"
            />
          ) : (
            <div className="flex items-center justify-center w-full h-full text-muted-foreground">
              <ImageIcon className="w-6 h-6" />
            </div>
          )}
        </div>
        {!readOnly && (
        <div className="flex flex-col gap-2">
          <input
            ref={inputRef}
            type="file"
            accept="image/*"
            className="hidden"
            onChange={(e) => void handleFile(e.target.files?.[0] ?? undefined)}
          />
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={uploading}
            onClick={() => inputRef.current?.click()}
          >
            {uploading ? (
              <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" />
            ) : (
              <Upload className="mr-1 h-3.5 w-3.5" />
            )}
            이미지 업로드
          </Button>
          {value && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="text-destructive hover:text-destructive"
              disabled={uploading}
              onClick={() => onChange('')}
            >
              <X className="mr-1 h-3.5 w-3.5" />
              제거
            </Button>
          )}
        </div>
        )}
      </div>
      <p className="text-xs text-muted-foreground">
        {isBrandCategory
          ? '메인 페이지 브랜드 섹션과 브랜드 페이지 상단에 로고로 노출됩니다. 권장: 정사각형(1:1), 최소 200×200px, 흰색·투명 배경, 10MB 이하. 정사각형 타일에 그대로 담기므로 정사각 로고가 가장 좋습니다.'
          : '고객 카테고리 화면에 노출되는 대표 이미지입니다. (권장: 정사각형, 10MB 이하)'}
      </p>
    </div>
  );
}

function extractMessage(e: unknown): string | undefined {
  if (typeof e === 'object' && e && 'message' in e) {
    const m = (e as { message?: unknown }).message;
    if (typeof m === 'string') return m;
  }
  return undefined;
}
