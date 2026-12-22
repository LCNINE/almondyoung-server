'use client';

import Image from 'next/image';
import {
  useLayoutEffect,
  useRef,
  useState,
  type ChangeEvent,
  type KeyboardEvent,
} from 'react';
import {
  DndContext,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
  type CollisionDetection,
  type DragEndEvent,
  type Modifier,
} from '@dnd-kit/core';
import {
  SortableContext,
  horizontalListSortingStrategy,
  useSortable,
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { ImagePlus, X } from 'lucide-react';
import { toast } from 'sonner';
import { Spinner } from '@/components/ui/spinner';
import {
  PRODUCT_IMAGE_CONTEXT_ID,
  uploadFileToFileService,
} from '@/lib/api/domains/files/upload.client';
import { cn } from '@/lib/utils/ui';
import { resolvePublicFileUrl } from '@/lib/utils/file-url';
import type { ReportWork } from '../../use-report-work';
import { PRODUCT_ADDITIONAL_IMAGE_LIMIT } from '../../products-detail/components/images/product-images-model';

export const PHOTO_LIMIT = PRODUCT_ADDITIONAL_IMAGE_LIMIT + 1;

const stayOnLine: Modifier = ({ transform }) => ({ ...transform, y: 0 });

function contains(box: DOMRect | undefined, point: { x: number; y: number }) {
  return (
    box !== undefined &&
    point.x >= box.left &&
    point.x <= box.right &&
    point.y >= box.top &&
    point.y <= box.bottom
  );
}

type Props = {
  id: string;
  photos: string[];
  readOnly: boolean;
  onChange: (update: (photos: string[]) => string[]) => void;
  onWorkChange: ReportWork;
};

type PhotoProps = {
  fileId: string;
  index: number;
  readOnly: boolean;
  onMakeMain: () => void;
  onRemove: () => void;
  onKeyDown: (event: KeyboardEvent<HTMLButtonElement>) => void;
};

function Photo({
  fileId,
  index,
  readOnly,
  onMakeMain,
  onRemove,
  onKeyDown,
}: PhotoProps) {
  const {
    listeners,
    setNodeRef,
    setActivatorNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id: fileId, disabled: readOnly });
  const isMain = index === 0;
  const name = isMain ? '대표 사진' : `${index + 1}번째 사진`;

  return (
    <li
      ref={setNodeRef}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      className={cn(
        'group relative shrink-0 motion-reduce:transition-none!',
        isMain ? 'size-[148px]' : 'size-[104px]',
        isDragging && 'z-10 opacity-80'
      )}
    >
      <button
        ref={setActivatorNodeRef}
        type="button"
        data-photo={fileId}
        aria-label={
          readOnly ? name : `${name}. 왼쪽, 오른쪽 방향키로 순서를 바꿔요`
        }
        className={cn(
          'relative block size-full touch-none overflow-hidden rounded-md border bg-gray-50',
          isMain && 'border-2 border-gray-800',
          !readOnly && 'cursor-grab active:cursor-grabbing'
        )}
        {...listeners}
        onKeyDown={onKeyDown}
      >
        <Image
          src={resolvePublicFileUrl(fileId) ?? ''}
          alt=""
          fill
          draggable={false}
          sizes="148px"
          className="object-contain"
          unoptimized
        />
      </button>

      {isMain && (
        <span className="pointer-events-none absolute bottom-1.5 left-1.5 rounded bg-gray-800 px-1.5 py-0.5 text-xs font-medium text-white">
          대표
        </span>
      )}

      {!readOnly && !isMain && (
        <button
          type="button"
          className="absolute inset-x-1.5 bottom-1.5 cursor-pointer rounded bg-white/95 py-0.5 text-xs font-medium text-gray-900 opacity-0 shadow group-focus-within:opacity-100 group-hover:opacity-100"
          onClick={onMakeMain}
        >
          대표로
        </button>
      )}

      {!readOnly && (
        <button
          type="button"
          aria-label={`${name} 지우기`}
          className="absolute top-1.5 right-1.5 grid size-6 cursor-pointer place-items-center rounded-full bg-white/95 text-gray-900 opacity-0 shadow group-focus-within:opacity-100 group-hover:opacity-100"
          onClick={onRemove}
        >
          <X className="size-3.5" />
        </button>
      )}
    </li>
  );
}

function appendPhotos(photos: string[], added: string[]): string[] {
  return [...new Set([...photos, ...added])].slice(0, PHOTO_LIMIT);
}

function placePhoto(photos: string[], fileId: string, index: number): string[] {
  const others = photos.filter((photo) => photo !== fileId);

  return [...others.slice(0, index), fileId, ...others.slice(index)];
}

function tellOverLimit(count: number) {
  toast(
    `사진은 ${PHOTO_LIMIT}장까지 넣을 수 있어요. ${count}장은 넣지 않았어요.`
  );
}

export function ProductPhotos({
  id,
  photos,
  readOnly,
  onChange,
  onWorkChange,
}: Props) {
  const stripRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const movedByKey = useRef<string | null>(null);
  const latest = useRef(photos);
  const [uploading, setUploading] = useState(false);
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 10 } })
  );

  useLayoutEffect(() => {
    latest.current = photos;

    if (movedByKey.current) {
      listRef.current
        ?.querySelector<HTMLElement>(`[data-photo="${movedByKey.current}"]`)
        ?.focus();
      movedByKey.current = null;
    }
  }, [photos]);

  function tell(message: string, undo: () => void) {
    toast(message, { action: { label: '되돌리기', onClick: undo } });
  }

  function move(from: number, to: number) {
    if (from === to || from < 0 || to < 0 || to >= photos.length) {
      return;
    }

    const fileId = photos[from];

    onChange((current) => placePhoto(current, fileId, to));
    tell(
      from === 0 || to === 0
        ? '대표 사진을 바꿨어요.'
        : '사진 순서를 바꿨어요.',
      () =>
        onChange((current) =>
          current.includes(fileId) ? placePhoto(current, fileId, from) : current
        )
    );
  }

  function remove(index: number) {
    const fileId = photos[index];
    const mainMoves = index === 0 && photos.length > 1;

    onChange((current) => current.filter((photo) => photo !== fileId));
    tell(
      mainMoves
        ? '대표 사진을 지웠어요. 다음 사진이 대표가 돼요.'
        : '사진을 지웠어요.',
      () => {
        if (latest.current.length >= PHOTO_LIMIT) {
          toast.error(
            `사진이 ${PHOTO_LIMIT}장이라 되돌리지 못했어요. 한 장을 지우고 다시 넣어 주세요.`
          );

          return;
        }

        onChange((current) => placePhoto(current, fileId, index));
      }
    );
  }

  const detectInStrip: CollisionDetection = (args) => {
    const point = args.pointerCoordinates;
    const inside =
      point &&
      [stripRef, listRef].every((ref) =>
        contains(ref.current?.getBoundingClientRect(), point)
      );

    return inside ? closestCenter(args) : [];
  };

  function handleDragEnd({ active, over }: DragEndEvent) {
    if (over) {
      move(photos.indexOf(`${active.id}`), photos.indexOf(`${over.id}`));
    }
  }

  function handleKeyDown(
    event: KeyboardEvent<HTMLButtonElement>,
    index: number
  ) {
    const isArrow = event.key === 'ArrowLeft' || event.key === 'ArrowRight';

    if (readOnly || !isArrow) {
      return;
    }

    const step = event.key === 'ArrowLeft' ? -1 : 1;

    event.preventDefault();
    movedByKey.current = photos[index];
    move(index, index + step);
  }

  async function handleFiles(event: ChangeEvent<HTMLInputElement>) {
    const files = [...(event.target.files ?? [])];
    const accepted = files.slice(0, PHOTO_LIMIT - photos.length);
    event.target.value = '';

    if (files.length > accepted.length) {
      tellOverLimit(files.length - accepted.length);
    }

    if (accepted.length === 0) {
      return;
    }

    setUploading(true);
    onWorkChange('saving');

    const results = await Promise.allSettled(
      accepted.map((file) =>
        uploadFileToFileService(file, {
          contextId: PRODUCT_IMAGE_CONTEXT_ID,
          isPublic: true,
        })
      )
    );
    const added = results.flatMap((result) =>
      result.status === 'fulfilled' ? [result.value.id] : []
    );

    const room = PHOTO_LIMIT - latest.current.length;

    if (added.length > 0) {
      onChange((current) => appendPhotos(current, added));
    }

    if (added.length > room) {
      tellOverLimit(added.length - room);
    }

    if (added.length < accepted.length) {
      toast.error(
        `사진 ${accepted.length - added.length}장을 올리지 못했어요. 다시 골라 주세요.`
      );
    }

    setUploading(false);
    onWorkChange('settled');
  }

  return (
    <div id={id} tabIndex={-1} className="flex flex-col gap-2 outline-none">
      <div className="flex items-baseline gap-2">
        <span className="text-sm font-medium">
          사진 {photos.length}/{PHOTO_LIMIT}
        </span>
        <span className="text-xs text-gray-500">
          맨 앞이 대표 사진이에요. 끌어서 순서를 바꿔요.
        </span>
      </div>

      <div ref={stripRef} className="flex items-end gap-3 overflow-x-auto p-1">
        <DndContext
          sensors={sensors}
          collisionDetection={detectInStrip}
          modifiers={[stayOnLine]}
          onDragEnd={handleDragEnd}
        >
          <SortableContext
            items={photos}
            strategy={horizontalListSortingStrategy}
          >
            <ul
              ref={listRef}
              className="flex shrink-0 items-end gap-3 empty:hidden"
            >
              {photos.map((fileId, index) => (
                <Photo
                  key={fileId}
                  fileId={fileId}
                  index={index}
                  readOnly={readOnly}
                  onMakeMain={() => move(index, 0)}
                  onRemove={() => remove(index)}
                  onKeyDown={(event) => handleKeyDown(event, index)}
                />
              ))}
            </ul>
          </SortableContext>
        </DndContext>

        {!readOnly && photos.length < PHOTO_LIMIT && (
          <label
            className={cn(
              'flex size-[104px] shrink-0 cursor-pointer flex-col items-center justify-center gap-1 rounded-md border border-dashed border-gray-300 text-sm text-gray-600 focus-within:border-[#1c84c6] hover:bg-gray-50',
              uploading && 'pointer-events-none'
            )}
          >
            {uploading ? (
              <Spinner size="sm" />
            ) : (
              <ImagePlus className="size-5" />
            )}
            {uploading ? '올리는 중' : '사진 추가'}
            <input
              type="file"
              multiple
              accept="image/jpeg,image/png,image/webp"
              className="sr-only"
              disabled={uploading}
              onChange={(event) => void handleFiles(event)}
            />
          </label>
        )}
      </div>
    </div>
  );
}
