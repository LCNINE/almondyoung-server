'use client';

import { useState } from 'react';
import {
  DndContext,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
} from '@dnd-kit/core';
import {
  SortableContext,
  arrayMove,
  useSortable,
  verticalListSortingStrategy,
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { GripVertical } from 'lucide-react';
import { toast } from 'sonner';
import { Can } from '@/components/auth/can';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { usePermissionCheck } from '@/hooks/use-permission';
import {
  useCreateInteriorTour,
  useDeleteInteriorTour,
  useInteriorTourCategories,
  useInteriorTours,
  useReorderInteriorTours,
  useSaveInteriorTourCategories,
  useUpdateInteriorTour,
} from '@/lib/services/products';
import type { InteriorTourDto } from '@/lib/types/dto/products';
import { resolvePublicFileUrl } from '@/lib/utils/file-url';
import { AREA_BAND_OPTIONS, areaBandLabel } from '../../form';
import { CategoriesDialog } from '../categories-dialog';
import { TourDeleteDialog } from '../delete-dialog';
import { TourFormDialog } from '../tour-form-dialog';

type ModelFilter = 'all' | 'yes' | 'no';

const FILTERED_HINT = '필터를 켜면 순서를 바꿀 수 없습니다. 초기화한 뒤 순서 칸을 끌어 주세요.';
const SORT_HINT =
  '줄을 끌어 스토어프론트 목록 순서를 바꿉니다. 3D 모델이 없는 매장은 스토어프론트에서 사진 탭만 보입니다.';

function toModelFilter(value: string): ModelFilter {
  if (value === 'yes' || value === 'no') {
    return value;
  }

  return 'all';
}

function megabytes(bytes: number | null): string {
  return `${((bytes ?? 0) / 1048576).toFixed(1)}MB`;
}

function dateOf(iso: string): string {
  return iso.slice(0, 10);
}

type RowProps = {
  tour: InteriorTourDto;
  order: number;
  dragEnabled: boolean;
  canPublish: boolean;
  canEdit: boolean;
  canDelete: boolean;
  onPublish: (tour: InteriorTourDto, next: boolean) => void;
  onEdit: (tour: InteriorTourDto) => void;
  onDelete: (tour: InteriorTourDto) => void;
};

function TourRow({
  tour,
  order,
  dragEnabled,
  canPublish,
  canEdit,
  canDelete,
  onPublish,
  onEdit,
  onDelete,
}: RowProps) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: tour.id,
    disabled: !dragEnabled,
  });
  const coverUrl = resolvePublicFileUrl(tour.photoFileIds[0]);

  return (
    <TableRow
      ref={setNodeRef}
      style={{ transform: CSS.Transform.toString(transform), transition, opacity: isDragging ? 0.4 : 1 }}
    >
      <TableCell className="text-muted-foreground">
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            aria-label={`${tour.name} 순서 바꾸기`}
            disabled={!dragEnabled}
            className="text-muted-foreground cursor-grab touch-none disabled:cursor-not-allowed disabled:opacity-40"
            {...attributes}
            {...listeners}
          >
            <GripVertical className="size-3.5" />
          </button>
          {order}
        </div>
      </TableCell>
      <TableCell>
        {coverUrl ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={coverUrl} alt="" className="h-10 w-16 rounded object-cover" />
        ) : (
          <div className="bg-muted h-10 w-16 rounded" />
        )}
      </TableCell>
      <TableCell className="font-medium">{tour.name}</TableCell>
      <TableCell>{tour.categoryName}</TableCell>
      <TableCell className="whitespace-nowrap">
        {tour.areaBand ? areaBandLabel(tour.areaBand) : <span className="text-muted-foreground">미입력</span>}
      </TableCell>
      <TableCell>
        {tour.modelFileId ? (
          <span className="inline-flex items-center gap-1.5">
            <span className="size-1.5 rounded-full bg-green-600" />
            {tour.modelFileName} · {megabytes(tour.modelSizeBytes)}
          </span>
        ) : (
          <span className="text-muted-foreground">없음 · 사진만</span>
        )}
      </TableCell>
      <TableCell>{tour.photoFileIds.length}장</TableCell>
      <TableCell>
        <Switch
          checked={tour.isPublished}
          disabled={!canPublish}
          aria-label={`${tour.name} 공개`}
          onCheckedChange={(next) => onPublish(tour, next)}
        />
      </TableCell>
      <TableCell className="text-muted-foreground">{dateOf(tour.updatedAt)}</TableCell>
      <TableCell className="text-right whitespace-nowrap">
        {canEdit && (
          <Button variant="outline" size="sm" onClick={() => onEdit(tour)}>
            수정
          </Button>
        )}
        {canDelete && (
          <Button variant="ghost" size="sm" onClick={() => onDelete(tour)}>
            삭제
          </Button>
        )}
      </TableCell>
    </TableRow>
  );
}

export function ToursTable() {
  const toursQuery = useInteriorTours();
  const categoriesQuery = useInteriorTourCategories();
  const updateMutation = useUpdateInteriorTour();
  const deleteMutation = useDeleteInteriorTour();
  const reorderMutation = useReorderInteriorTours();
  const { canRun } = usePermissionCheck();

  const [categoryFilter, setCategoryFilter] = useState('all');
  const [modelFilter, setModelFilter] = useState<ModelFilter>('all');
  const [areaFilter, setAreaFilter] = useState('all');
  const [query, setQuery] = useState('');
  const [formOpen, setFormOpen] = useState(false);
  const [editTarget, setEditTarget] = useState<InteriorTourDto | null>(null);
  const [categoriesOpen, setCategoriesOpen] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<InteriorTourDto | null>(null);
  const [pendingIds, setPendingIds] = useState<string[] | null>(null);

  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 6 } }));

  const categories = categoriesQuery.data ?? [];
  const serverTours = toursQuery.data ?? [];
  const byId = new Map(serverTours.map((t) => [t.id, t]));
  const ordered = pendingIds
    ? pendingIds.flatMap((id) => {
        const tour = byId.get(id);

        return tour ? [tour] : [];
      })
    : serverTours;

  const keyword = query.trim();
  const filtered = categoryFilter !== 'all' || areaFilter !== 'all' || modelFilter !== 'all' || keyword !== '';
  const visible = ordered.filter(
    (t) =>
      (categoryFilter === 'all' || t.categoryId === categoryFilter) &&
      (areaFilter === 'all' || (t.areaBand ?? 'none') === areaFilter) &&
      (modelFilter === 'all' || (modelFilter === 'yes') === !!t.modelFileId) &&
      (!keyword || t.name.includes(keyword))
  );

  const canReorder = canRun(useReorderInteriorTours);
  const dragEnabled = !filtered && canReorder;

  const resetFilters = () => {
    setCategoryFilter('all');
    setAreaFilter('all');
    setModelFilter('all');
    setQuery('');
  };

  const handleDragEnd = async (event: DragEndEvent) => {
    const { active, over } = event;

    if (!over || active.id === over.id) {
      return;
    }

    const ids = ordered.map((t) => t.id);
    const next = arrayMove(ids, ids.indexOf(String(active.id)), ids.indexOf(String(over.id)));
    setPendingIds(next);

    try {
      await reorderMutation.mutateAsync(next);
      toast.success('순서를 바꿨습니다. 스토어프론트에도 이 순서로 보입니다.');
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '순서를 바꾸지 못했습니다.');
    } finally {
      setPendingIds(null);
    }
  };

  const handlePublish = async (tour: InteriorTourDto, next: boolean) => {
    try {
      await updateMutation.mutateAsync({ id: tour.id, dto: { isPublished: next } });
      toast.success(next ? `${tour.name} 을(를) 공개했습니다.` : `${tour.name} 을(를) 숨겼습니다.`);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '공개 상태를 바꾸지 못했습니다.');
    }
  };

  const handleDeleteConfirm = async () => {
    if (!deleteTarget) {
      return;
    }

    try {
      await deleteMutation.mutateAsync(deleteTarget.id);
      toast.success(`${deleteTarget.name} 을(를) 삭제했습니다.`);
      setDeleteTarget(null);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '삭제하지 못했습니다.');
    }
  };

  const openCreate = () => {
    setEditTarget(null);
    setFormOpen(true);
  };

  const openEdit = (tour: InteriorTourDto) => {
    setEditTarget(tour);
    setFormOpen(true);
  };

  return (
    <>
      <div className="flex flex-wrap items-center gap-2 px-4 pt-4">
        <Can run={useCreateInteriorTour}>
          <Button size="sm" onClick={openCreate}>
            인테리어 등록
          </Button>
        </Can>
        <Can run={useSaveInteriorTourCategories}>
          <Button
            size="sm"
            variant="outline"
            disabled={!categoriesQuery.isSuccess}
            onClick={() => setCategoriesOpen(true)}
          >
            업종 관리
          </Button>
        </Can>

        <div className="flex-1" />

        <label className="text-muted-foreground flex items-center gap-1.5 text-sm">
          업종
          <Select value={categoryFilter} onValueChange={setCategoryFilter}>
            <SelectTrigger size="sm" className="w-36">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">전체</SelectItem>
              {categories.map((c) => (
                <SelectItem key={c.id} value={c.id}>
                  {c.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </label>
        <label className="text-muted-foreground flex items-center gap-1.5 text-sm">
          평수
          <Select value={areaFilter} onValueChange={setAreaFilter}>
            <SelectTrigger size="sm" className="w-28">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">전체</SelectItem>
              {AREA_BAND_OPTIONS.map((option) => (
                <SelectItem key={option.value} value={option.value}>
                  {option.label}
                </SelectItem>
              ))}
              <SelectItem value="none">미입력</SelectItem>
            </SelectContent>
          </Select>
        </label>
        <label className="text-muted-foreground flex items-center gap-1.5 text-sm">
          3D
          <Select value={modelFilter} onValueChange={(v) => setModelFilter(toModelFilter(v))}>
            <SelectTrigger size="sm" className="w-24">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">전체</SelectItem>
              <SelectItem value="yes">있음</SelectItem>
              <SelectItem value="no">없음</SelectItem>
            </SelectContent>
          </Select>
        </label>
        <Input
          type="search"
          aria-label="매장 이름 검색"
          placeholder="매장 이름 검색"
          className="h-8 w-52"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        {filtered && (
          <Button size="sm" variant="ghost" onClick={resetFilters}>
            초기화
          </Button>
        )}
      </div>

      <div className="overflow-x-auto px-4 pt-3 pb-4">
        <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={handleDragEnd}>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>순서</TableHead>
                <TableHead>사진</TableHead>
                <TableHead>매장 이름</TableHead>
                <TableHead>업종</TableHead>
                <TableHead>평수</TableHead>
                <TableHead>3D 모델</TableHead>
                <TableHead>사진 수</TableHead>
                <TableHead>공개</TableHead>
                <TableHead>수정일</TableHead>
                <TableHead />
              </TableRow>
            </TableHeader>
            <TableBody>
              <SortableContext
                items={visible.map((t) => t.id)}
                strategy={verticalListSortingStrategy}
              >
                {visible.map((tour) => (
                  <TourRow
                    key={tour.id}
                    tour={tour}
                    order={ordered.indexOf(tour) + 1}
                    dragEnabled={dragEnabled}
                    canPublish={canRun(useUpdateInteriorTour)}
                    canEdit={canRun(useUpdateInteriorTour)}
                    canDelete={canRun(useDeleteInteriorTour)}
                    onPublish={handlePublish}
                    onEdit={openEdit}
                    onDelete={setDeleteTarget}
                  />
                ))}
              </SortableContext>
            </TableBody>
          </Table>
        </DndContext>

        {!toursQuery.isLoading && visible.length === 0 && (
          <div className="text-muted-foreground py-10 text-center text-sm">
            {serverTours.length === 0
              ? '등록된 인테리어가 없습니다.'
              : '조건에 맞는 인테리어가 없습니다.'}
          </div>
        )}

        <p className="text-muted-foreground mt-3 text-xs">{filtered ? FILTERED_HINT : SORT_HINT}</p>
      </div>

      <TourFormDialog
        open={formOpen}
        target={editTarget}
        categories={categories}
        onOpenChange={setFormOpen}
      />

      <CategoriesDialog
        open={categoriesOpen && categoriesQuery.isSuccess}
        categories={categories}
        onOpenChange={setCategoriesOpen}
      />

      <TourDeleteDialog
        target={deleteTarget}
        isLoading={deleteMutation.isPending}
        onConfirm={handleDeleteConfirm}
        onClose={() => setDeleteTarget(null)}
      />
    </>
  );
}
