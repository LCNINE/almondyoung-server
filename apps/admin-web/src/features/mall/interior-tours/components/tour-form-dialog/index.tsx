'use client';

import { useState, type ChangeEvent } from 'react';
import { Box, Phone, Plus, X } from 'lucide-react';
import { toast } from 'sonner';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import {
  INTERIOR_TOUR_MODEL_CONTEXT_ID,
  INTERIOR_TOUR_PHOTO_CONTEXT_ID,
  uploadFileToFileService,
} from '@/lib/api/domains/files/upload.client';
import { useCreateInteriorTour, useUpdateInteriorTour } from '@/lib/services/products';
import type {
  InteriorTourCategoryDto,
  InteriorTourAreaBand,
  InteriorTourContactDto,
  InteriorTourDto,
} from '@/lib/types/dto/products';
import { cn } from '@/lib/utils';
import { resolvePublicFileUrl } from '@/lib/utils/file-url';
import { asGlbFile } from '@/features/inventory/sku-field-capture/model-handoff';
import { glbChecks, inspectGlb, interiorGlbProblem } from '../../glb-inspect';
import {
  AREA_BAND_OPTIONS,
  MAX_PHOTOS_MESSAGE,
  MAX_TOUR_PHOTOS,
  areaBandLabel,
  toAreaBand,
  validateTourForm,
} from '../../form';
import { CategoriesForm } from '../categories-dialog';
import { CategoryPicker } from '../category-picker';
import { ContactPicker } from '../contact-picker';

type ModelState = {
  fileId: string;
  fileName: string;
  sizeBytes: number;
  checks: { ok: boolean; text: string }[];
};

type ContactState = Pick<InteriorTourContactDto, 'id' | 'name' | 'phone'>;

type Props = {
  open: boolean;
  target: InteriorTourDto | null;
  categories: InteriorTourCategoryDto[];
  onOpenChange: (open: boolean) => void;
};

function megabytes(bytes: number): string {
  return `${(bytes / 1048576).toFixed(1)}MB`;
}

export function TourFormDialog({ open, target, categories, onOpenChange }: Props) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[90vh] w-[calc(100vw-2rem)] flex-col gap-0 overflow-hidden p-0 sm:max-w-[1060px]">
        {open && (
          <TourFormScreens
            key={target?.id ?? 'new'}
            target={target}
            categories={categories}
            onClose={() => onOpenChange(false)}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

function TourFormScreens({
  target,
  categories,
  onClose,
}: {
  target: InteriorTourDto | null;
  categories: InteriorTourCategoryDto[];
  onClose: () => void;
}) {
  const [managingCategories, setManagingCategories] = useState(false);

  return (
    <>
      <div className={cn('flex min-h-0 flex-1 flex-col', managingCategories && 'hidden')}>
        <TourForm
          target={target}
          categories={categories}
          onClose={onClose}
          onManageCategories={() => setManagingCategories(true)}
        />
      </div>
      {managingCategories && (
        <CategoriesForm
          categories={categories}
          backLabel="등록 창으로 돌아가기"
          onClose={() => setManagingCategories(false)}
        />
      )}
    </>
  );
}

function TourForm({
  target,
  categories,
  onClose,
  onManageCategories,
}: {
  target: InteriorTourDto | null;
  categories: InteriorTourCategoryDto[];
  onClose: () => void;
  onManageCategories: () => void;
}) {
  const createMutation = useCreateInteriorTour();
  const updateMutation = useUpdateInteriorTour();

  const [name, setName] = useState(target?.name ?? '');
  const [categoryId, setCategoryId] = useState(target?.categoryId ?? categories[0]?.id ?? '');
  const [photoFileIds, setPhotoFileIds] = useState<string[]>(target?.photoFileIds ?? []);
  const [model, setModel] = useState<ModelState | null>(
    target?.modelFileId
      ? {
          fileId: target.modelFileId,
          fileName: target.modelFileName ?? '',
          sizeBytes: target.modelSizeBytes ?? 0,
          checks: [],
        }
      : null
  );
  const [contact, setContact] = useState<ContactState | null>(
    target?.contactId
      ? { id: target.contactId, name: target.contactName ?? '', phone: target.contactPhone ?? '' }
      : null
  );
  const [areaBand, setAreaBand] = useState<InteriorTourAreaBand | null>(target?.areaBand ?? null);
  const [isPublished, setIsPublished] = useState(target?.isPublished ?? true);
  const [tried, setTried] = useState(false);
  const [uploadingPhotos, setUploadingPhotos] = useState(false);
  const [uploadingModel, setUploadingModel] = useState(false);
  const [modelProblem, setModelProblem] = useState('');

  const uploading = uploadingPhotos || uploadingModel;
  const saving = createMutation.isPending || updateMutation.isPending;
  const selectedCategoryId = categories.some((c) => c.id === categoryId) ? categoryId : '';
  const errors = validateTourForm({ name, categoryId: selectedCategoryId, photoFileIds });
  const categoryName = categories.find((c) => c.id === selectedCategoryId)?.name ?? '';
  const coverUrl = resolvePublicFileUrl(photoFileIds[0]);
  const has3d = !!model;

  const handlePhotos = async (e: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? []);
    e.target.value = '';

    if (files.length === 0) {
      return;
    }

    if (photoFileIds.length + files.length > MAX_TOUR_PHOTOS) {
      toast.error(MAX_PHOTOS_MESSAGE);

      return;
    }

    setUploadingPhotos(true);

    try {
      const uploaded: string[] = [];

      for (const file of files) {
        const result = await uploadFileToFileService(file, {
          contextId: INTERIOR_TOUR_PHOTO_CONTEXT_ID,
          isPublic: true,
        });
        uploaded.push(result.id);
      }

      setPhotoFileIds((prev) => [...prev, ...uploaded]);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '사진을 올리지 못했습니다.');
    } finally {
      setUploadingPhotos(false);
    }
  };

  const handleGlb = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';

    if (!file) {
      return;
    }

    const problem = interiorGlbProblem(file);

    if (problem) {
      setModelProblem(problem);

      return;
    }

    setModelProblem('');
    setUploadingModel(true);

    try {
      const checks = glbChecks(inspectGlb(await file.arrayBuffer()));
      const result = await uploadFileToFileService(asGlbFile(file), {
        contextId: INTERIOR_TOUR_MODEL_CONTEXT_ID,
        isPublic: true,
        compress: false,
      });

      setModel({ fileId: result.id, fileName: file.name, sizeBytes: file.size, checks });
    } catch (error) {
      setModelProblem(error instanceof Error ? error.message : '3D 모델을 올리지 못했습니다.');
    } finally {
      setUploadingModel(false);
    }
  };

  const makeCover = (fileId: string) => {
    setPhotoFileIds((prev) => [fileId, ...prev.filter((id) => id !== fileId)]);
  };

  const submit = async () => {
    if (Object.keys(errors).length > 0) {
      setTried(true);

      return;
    }

    try {
      if (target) {
        await updateMutation.mutateAsync({
          id: target.id,
          dto: {
            name: name.trim(),
            categoryId: selectedCategoryId,
            photoFileIds,
            modelFileId: model?.fileId ?? null,
            modelFileName: model?.fileName ?? null,
            modelSizeBytes: model?.sizeBytes ?? null,
            contactId: contact?.id ?? null,
            areaBand,
            isPublished,
          },
        });
        toast.success(`${name.trim()} 을(를) 저장했습니다.`);
      } else {
        await createMutation.mutateAsync({
          name: name.trim(),
          categoryId: selectedCategoryId,
          photoFileIds,
          modelFileId: model?.fileId,
          modelFileName: model?.fileName,
          modelSizeBytes: model?.sizeBytes,
          contactId: contact?.id,
          areaBand,
          isPublished,
        });
        toast.success(`${name.trim()} 을(를) 등록했습니다. 목록 맨 위에 붙습니다.`);
      }

      onClose();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '저장하지 못했습니다.');
    }
  };

  return (
    <>
      <DialogHeader className="shrink-0 border-b px-6 py-5">
        <DialogTitle>{target ? '인테리어 수정' : '인테리어 등록'}</DialogTitle>
        <DialogDescription>
          매장 사진과 3D 모델 파일을 올리면 스토어프론트 인테리어 메뉴에 보입니다.
        </DialogDescription>
      </DialogHeader>

      <div className="grid min-h-0 flex-1 grid-cols-1 gap-6 overflow-y-auto px-6 py-5 lg:grid-cols-[minmax(0,1fr)_340px]">
        <div className="flex min-w-0 flex-col gap-5">
          <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_200px_140px]">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="tour-name">매장 이름</Label>
              <Input
                id="tour-name"
                value={name}
                placeholder="예: 네일 아틀리에"
                aria-invalid={tried && !!errors.name}
                onChange={(e) => setName(e.target.value)}
              />
              {tried && errors.name && <p className="text-destructive text-xs">{errors.name}</p>}
            </div>

            <div className="flex flex-col gap-1.5">
              <div className="flex items-baseline justify-between gap-2">
                <span className="text-sm font-medium">업종</span>
                <button
                  type="button"
                  onClick={onManageCategories}
                  className="text-muted-foreground hover:text-foreground text-xs underline underline-offset-2"
                >
                  업종 관리
                </button>
              </div>
              <CategoryPicker
                categories={categories}
                value={selectedCategoryId}
                invalid={tried && !!errors.categoryId}
                onChange={setCategoryId}
              />
              {tried && errors.categoryId && <p className="text-destructive text-xs">{errors.categoryId}</p>}
            </div>

            <div className="flex flex-col gap-1.5">
              <Label htmlFor="tour-area-band">평수</Label>
              <Select value={areaBand ?? 'none'} onValueChange={(v) => setAreaBand(toAreaBand(v))}>
                <SelectTrigger id="tour-area-band" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">선택 안 함</SelectItem>
                  {AREA_BAND_OPTIONS.map((option) => (
                    <SelectItem key={option.value} value={option.value}>
                      {option.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>

          <div className="flex flex-col gap-2">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <span className="text-sm font-medium">사진</span>
              <span className="text-muted-foreground text-xs">
                사진을 누르면 대표가 됩니다 · 대표 사진이 목록 카드에 보입니다
              </span>
            </div>
            <div className="flex flex-wrap gap-2">
              {photoFileIds.map((fileId, index) => (
                <div key={fileId} className="relative">
                  <button
                    type="button"
                    aria-label={index === 0 ? '대표 사진' : `${index + 1}번째 사진, 누르면 대표로`}
                    onClick={() => makeCover(fileId)}
                    className={cn(
                      'bg-muted block h-[72px] w-24 overflow-hidden rounded-md p-0',
                      index === 0 ? 'border-foreground border-2' : 'border'
                    )}
                  >
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={resolvePublicFileUrl(fileId) ?? ''}
                      alt=""
                      className="size-full object-cover"
                    />
                  </button>
                  {index === 0 && (
                    <span className="bg-foreground text-background pointer-events-none absolute top-1 left-1 rounded px-1.5 text-[11px]">
                      대표
                    </span>
                  )}
                  <button
                    type="button"
                    aria-label="사진 빼기"
                    onClick={() => setPhotoFileIds((prev) => prev.filter((id) => id !== fileId))}
                    className="bg-background absolute -top-1.5 -right-1.5 flex size-5 items-center justify-center rounded-full border"
                  >
                    <X className="size-2.5" />
                  </button>
                </div>
              ))}
              <label className="text-muted-foreground bg-muted/40 flex h-[72px] w-24 cursor-pointer flex-col items-center justify-center gap-1 rounded-md border border-dashed text-xs">
                <input
                  type="file"
                  accept="image/*"
                  multiple
                  className="sr-only"
                  disabled={uploadingPhotos}
                  onChange={handlePhotos}
                />
                <Plus className="size-4" />
                {uploadingPhotos ? '올리는 중…' : '사진 추가'}
              </label>
            </div>
            {tried && errors.photos && <p className="text-destructive text-xs">{errors.photos}</p>}
          </div>

          <div className="flex flex-col gap-2">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <span className="text-sm font-medium">3D 모델 (GLB)</span>
              <span className="text-muted-foreground text-xs">
                선택 · 없으면 사진 탭만 보입니다
              </span>
            </div>

            {!model ? (
              <label className="bg-muted/40 flex cursor-pointer flex-col items-center gap-2 rounded-lg border border-dashed p-6 text-center">
                <input
                  type="file"
                  accept=".glb,model/gltf-binary"
                  className="sr-only"
                  disabled={uploadingModel}
                  onChange={handleGlb}
                />
                <Box className="text-muted-foreground size-6" />
                <span className="text-sm font-medium">
                  {uploadingModel ? '검사하고 올리는 중…' : 'GLB 파일을 눌러서 고르세요'}
                </span>
                <span className="text-muted-foreground text-xs">
                  최대 100MB · meshopt 또는 Draco 압축 · 미터 단위
                </span>
              </label>
            ) : (
              <div className="flex flex-col gap-3 rounded-lg border p-3.5">
                <div className="flex flex-wrap items-center gap-3">
                  <div className="bg-muted flex size-10 items-center justify-center rounded-md">
                    <Box className="text-muted-foreground size-5" />
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-sm font-medium">{model.fileName}</div>
                    <div className="text-muted-foreground text-xs">
                      {megabytes(model.sizeBytes)} · {uploadingModel ? '올리는 중…' : '업로드 완료'}
                    </div>
                  </div>
                  <label className="hover:bg-accent flex h-8 cursor-pointer items-center rounded-md border px-3 text-xs">
                    <input
                      type="file"
                      accept=".glb,model/gltf-binary"
                      className="sr-only"
                      disabled={uploadingModel}
                      onChange={handleGlb}
                    />
                    파일 바꾸기
                  </label>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    disabled={uploadingModel}
                    onClick={() => setModel(null)}
                  >
                    빼기
                  </Button>
                </div>

                {model.checks.length > 0 && (
                  <ul className="flex flex-col gap-1.5 text-sm">
                    {model.checks.map((check) => (
                      <li
                        key={check.text}
                        className={cn('flex items-center gap-2', !check.ok && 'text-destructive')}
                      >
                        <span aria-hidden="true">{check.ok ? '✓' : '!'}</span>
                        {check.text}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}

            {modelProblem && <p className="text-destructive text-sm">{modelProblem}</p>}
          </div>

          <div className="flex flex-col gap-1.5">
            <span className="text-sm font-medium">상담 연락처 (선택)</span>
            <ContactPicker
              value={contact?.id ?? null}
              onChange={(picked) =>
                setContact(picked ? { id: picked.id, name: picked.name, phone: picked.phone } : null)
              }
            />
            <p className="text-muted-foreground text-xs">
              한 번 등록한 연락처는 다른 매장에서도 골라 씁니다. 고르면 상세 화면에 전화 상담 버튼이 생깁니다.
            </p>
          </div>

          <label className="flex items-center gap-2.5 text-sm font-medium">
            <input
              type="checkbox"
              checked={isPublished}
              onChange={(e) => setIsPublished(e.target.checked)}
              className="size-4"
            />
            스토어프론트에 공개
          </label>
        </div>

        <aside
          aria-label="미리보기"
          className="bg-muted flex flex-col gap-3 self-start rounded-lg p-4"
        >
          <div className="text-muted-foreground text-xs font-medium">스토어프론트 미리보기</div>

          <div className="bg-background overflow-hidden rounded-xl shadow-sm">
            <div className="bg-muted relative h-40">
              {coverUrl && (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={coverUrl} alt="" className="size-full object-cover" />
              )}
              {has3d && (
                <span className="bg-background absolute top-2 left-2 rounded-full px-2 py-0.5 text-[11px] font-semibold">
                  3D
                </span>
              )}
              {!isPublished && (
                <span className="bg-foreground text-background absolute top-2 right-2 rounded-full px-2 py-0.5 text-[11px] font-semibold">
                  숨김 · 고객에게 안 보임
                </span>
              )}
            </div>
            <div className="p-3">
              <div className="text-muted-foreground text-xs">
                {[categoryName, areaBandLabel(areaBand)].filter(Boolean).join(' · ')}
              </div>
              <div className="mt-0.5 text-[15px] font-semibold">{name.trim() || '매장 이름'}</div>
            </div>
          </div>

          <div className="flex h-[200px] flex-col overflow-hidden rounded-xl bg-zinc-900">
            <div className="flex gap-1 p-2.5">
              {has3d && (
                <span className="rounded-full bg-white px-3 py-1 text-xs font-semibold text-zinc-950">
                  3D
                </span>
              )}
              <span
                className={cn(
                  'rounded-full px-3 py-1 text-xs',
                  has3d ? 'text-zinc-300' : 'bg-white font-semibold text-zinc-950'
                )}
              >
                사진 {photoFileIds.length}
              </span>
            </div>
            <div className="flex flex-1 items-center justify-center text-xs text-zinc-400">
              {has3d
                ? '상세 화면 3D 뷰어'
                : photoFileIds.length > 0
                  ? '상세 화면 사진 넘겨 보기'
                  : '사진을 올리면 여기 보입니다'}
            </div>
            {contact && (
              <div className="mx-2.5 mb-2.5 flex h-9 items-center justify-center gap-1.5 overflow-hidden rounded-lg bg-white px-2 text-xs font-semibold whitespace-nowrap text-zinc-950">
                <Phone className="size-3.5 shrink-0" />
                <span className="truncate">
                  {`${contact.name} 에게 전화 상담 · ${contact.phone}`}
                </span>
              </div>
            )}
          </div>
        </aside>
      </div>

      <DialogFooter className="bg-background shrink-0 border-t px-6 py-4">
        <Button variant="outline" onClick={onClose} disabled={saving}>
          취소
        </Button>
        <Button onClick={submit} disabled={uploading || saving}>
          {uploading ? '업로드 중…' : target ? '저장' : '등록'}
        </Button>
      </DialogFooter>
    </>
  );
}
