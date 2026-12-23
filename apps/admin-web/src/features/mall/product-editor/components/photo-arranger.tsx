'use client';

import { useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import {
  DndContext,
  DragOverlay,
  PointerSensor,
  useDroppable,
  useSensor,
  useSensors,
  type CollisionDetection,
  type DragEndEvent,
  type DragMoveEvent,
} from '@dnd-kit/core';
import { Button } from '@/components/ui/button';
import { resolvePublicFileUrl } from '@/lib/utils/file-url';
import { cn } from '@/lib/utils/ui';
import type { ProductOptionValueFormRow } from '../../products-detail/components/options/product-options-model';
import {
  DRAG_DISTANCE,
  DRAG_MEASURING,
  DROP_ANIMATION,
  LIFTED_CLASS,
  containsPoint,
  describeDrag,
  detectNearest,
  prefersReducedMotion,
  readDropTarget,
} from '../lib/drag-motion';
import type { PhotoBatch } from '../lib/use-photo-batch';
import { PhotoImage, PhotoSlot, PhotoTile, type Shift } from './photo-tile';

const TRAY_ID = 'photo-tray';

const detectSpot: CollisionDetection = (args) => {
  const tray = args.droppableRects.get(TRAY_ID);

  if (
    args.pointerCoordinates &&
    containsPoint(tray, args.pointerCoordinates) &&
    args.droppableContainers.some(({ id }) => id === TRAY_ID)
  ) {
    return [{ id: TRAY_ID }];
  }

  return detectNearest({
    ...args,
    droppableContainers: args.droppableContainers.filter(
      ({ id }) => id !== TRAY_ID
    ),
  });
};

function Tray({ over, children }: { over: boolean; children: ReactNode }) {
  const { setNodeRef } = useDroppable({ id: TRAY_ID });

  return (
    <section
      ref={setNodeRef}
      data-photo-tray
      aria-label="아직 안 넣은 사진"
      className={cn(
        'flex flex-col gap-2.5 rounded-lg bg-gray-100 p-3 outline-2 outline-transparent',
        over && 'outline-[#1c84c6]'
      )}
    >
      {children}
    </section>
  );
}

type Props = {
  batch: PhotoBatch;
  values: ProductOptionValueFormRow[];
  pickedId: string | null;
  onPick: (photoId: string | null) => void;
  onMove: (photoId: string, valueId: string | null) => void;
  onFill: (emptyValueIds: string[]) => void;
  onBroken: (photoId: string) => void;
  onDraggingChange: (isDragging: boolean) => void;
};

export function PhotoArranger({
  batch: { items, refused, progress },
  values,
  pickedId,
  onPick,
  onMove,
  onFill,
  onBroken,
  onDraggingChange,
}: Props) {
  const rootRef = useRef<HTMLDivElement>(null);
  const trayListRef = useRef<HTMLUListElement>(null);
  const sensors = useSensors(
    useSensor(PointerSensor, {
      activationConstraint: { distance: DRAG_DISTANCE },
    })
  );
  const [activeId, setActiveId] = useState<string | null>(null);
  const [over, setOver] = useState<{ id: string; shift: Shift | null } | null>(
    null
  );
  const [isMotionReduced, setIsMotionReduced] = useState(false);
  const [told, setTold] = useState('');
  const disabled = progress !== null;
  const itemByValue = new Map(items.map((item) => [item.valueId, item]));
  const loose = items.filter((item) => item.valueId === null);
  const picked = items.find((item) => item.id === pickedId);
  const active = items.find((item) => item.id === activeId);
  const emptyIds = values
    .filter((value) => !value.imageFileId && !itemByValue.has(value.clientId))
    .map((value) => value.clientId);

  function nameOfSpot(valueId: string | null): string {
    const value = values.find((item) => item.clientId === valueId);

    return value ? value.displayName.trim() || '이름 없는 값' : '안 넣은 사진';
  }

  function nameOf(id: string | number): string {
    const item = items.find((photo) => photo.id === id);

    return item
      ? item.file.name.normalize('NFC')
      : nameOfSpot(id === TRAY_ID ? null : `${id}`);
  }

  function move(photoId: string, valueId: string | null) {
    onMove(photoId, valueId);
    onPick(null);
    setTold(
      valueId === null
        ? `${nameOf(photoId)} 사진을 뺐어요.`
        : `${nameOf(photoId)} 사진을 ${nameOfSpot(valueId)}에 놓았어요.`
    );
  }

  function pressSlot(valueId: string) {
    const item = itemByValue.get(valueId);

    if (picked && picked.id !== item?.id) {
      move(picked.id, valueId);
    } else {
      onPick(picked || !item ? null : item.id);
    }
  }

  function pressLoose(photoId: string) {
    if (picked && picked.valueId !== null) {
      move(picked.id, null);
    } else {
      onPick(picked?.id === photoId ? null : photoId);
    }
  }

  function readShift(targetId: string, sourceId: string): Shift | null {
    const spots = [
      ...(rootRef.current?.querySelectorAll<HTMLElement>('[data-photo-spot]') ??
        []),
    ];
    const [target, source] = [targetId, sourceId].map((id) =>
      spots
        .find((spot) => spot.dataset.photoSpot === id)
        ?.parentElement?.getBoundingClientRect()
    );

    return target && source
      ? { x: source.left - target.left, y: source.top - target.top }
      : null;
  }

  function handleDragMove({ active: dragged, collisions }: DragMoveEvent) {
    const next = readDropTarget(collisions)?.id ?? null;
    const source = items.find((item) => item.id === dragged.id);

    if (next === (over?.id ?? null) || !source) {
      return;
    }

    if (next === null || next === (source.valueId ?? TRAY_ID)) {
      setOver(null);

      return;
    }

    setOver({
      id: next,
      shift: itemByValue.has(next)
        ? readShift(next, source.valueId ?? source.id)
        : null,
    });
  }

  function stopDragging() {
    setActiveId(null);
    setOver(null);
    onDraggingChange(false);
  }

  function handleDragEnd({ active: dragged, collisions }: DragEndEvent) {
    const target = readDropTarget(collisions);
    stopDragging();

    if (target) {
      move(`${dragged.id}`, target.id === TRAY_ID ? null : target.id);
    }
  }

  function noteOf(value: ProductOptionValueFormRow): ReactNode {
    const item = itemByValue.get(value.clientId);

    if (item?.failed) {
      return (
        <span className="block text-[13px] text-destructive">
          올리지 못했어요
        </span>
      );
    }

    return item && value.imageFileId ? (
      <span className="block text-[13px] text-gray-500">
        새 사진으로 바뀌어요
      </span>
    ) : null;
  }

  return (
    <div ref={rootRef} className="flex min-w-0 flex-col gap-3">
      <DndContext
        sensors={sensors}
        collisionDetection={detectSpot}
        measuring={DRAG_MEASURING}
        accessibility={{ announcements: describeDrag(nameOf) }}
        onDragStart={({ active: dragged }) => {
          setIsMotionReduced(prefersReducedMotion());
          setActiveId(`${dragged.id}`);
          onPick(null);
          onDraggingChange(true);
        }}
        onDragMove={handleDragMove}
        onDragCancel={stopDragging}
        onDragEnd={handleDragEnd}
      >
        {!disabled && (
          <Tray over={over?.id === TRAY_ID}>
            <div className="flex flex-wrap items-center gap-2">
              <p className="flex-1 text-sm font-bold">
                아직 안 넣은 사진 {loose.length}장
              </p>
              {picked && picked.valueId !== null && (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    move(picked.id, null);
                    trayListRef.current?.focus();
                  }}
                >
                  고른 사진 빼기
                </Button>
              )}
              {loose.length > 0 && emptyIds.length > 0 && (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    onFill(emptyIds);
                    onPick(null);
                    setTold('빈 옵션에 순서대로 넣었어요.');
                  }}
                >
                  빈 옵션에 순서대로 넣기
                </Button>
              )}
            </div>
            {loose.length === 0 && (
              <p className="text-sm text-gray-500">
                빼고 싶은 사진은 여기에 놓아 주세요.
              </p>
            )}
            <ul
              ref={trayListRef}
              tabIndex={-1}
              aria-label="안 넣은 사진"
              className="grid max-h-[130px] grid-cols-[repeat(auto-fill,minmax(88px,1fr))] gap-2.5 overflow-y-auto outline-none empty:max-h-0"
            >
              {loose.map((item) => (
                <li key={item.id}>
                  <PhotoTile
                    name={item.file.name.normalize('NFC')}
                    spotId={item.id}
                    item={item}
                    picked={pickedId === item.id}
                    over={false}
                    shift={null}
                    disabled={disabled}
                    onPress={() => pressLoose(item.id)}
                    onBroken={onBroken}
                  />
                </li>
              ))}
            </ul>
          </Tray>
        )}

        {refused.length > 0 && (
          <div className="rounded-lg border px-3 py-2.5 text-sm">
            <p className="font-bold">넣을 수 없는 파일 {refused.length}개</p>
            <ul className="mt-1 max-h-24 overflow-y-auto">
              {refused.map(({ id, name, reason }) => (
                <li key={id} className="break-words">
                  {name} <span className="text-gray-500">{reason}</span>
                </li>
              ))}
            </ul>
          </div>
        )}

        <ul
          data-photo-grid
          aria-label="옵션"
          className="grid max-h-[max(140px,calc(100vh-520px))] grid-cols-[repeat(auto-fill,minmax(88px,1fr))] gap-2.5 overflow-y-auto p-1"
        >
          {values.map((value) => {
            const item = itemByValue.get(value.clientId);
            const isOver = over?.id === value.clientId;

            return (
              <PhotoSlot
                key={value.clientId}
                name={nameOfSpot(value.clientId)}
                spotId={value.clientId}
                item={item}
                savedUrl={resolvePublicFileUrl(value.imageFileId)}
                picked={item !== undefined && pickedId === item.id}
                over={isOver}
                shift={isOver ? over.shift : null}
                disabled={disabled}
                onPress={() => pressSlot(value.clientId)}
                onBroken={onBroken}
              >
                {noteOf(value)}
              </PhotoSlot>
            );
          })}
        </ul>

        {createPortal(
          <DragOverlay
            dropAnimation={isMotionReduced ? null : DROP_ANIMATION}
            transition={isMotionReduced ? 'none' : undefined}
          >
            {active && (
              <span
                className={cn(
                  LIFTED_CLASS,
                  'block size-full cursor-grabbing overflow-hidden rounded-md border bg-white'
                )}
              >
                <PhotoImage src={active.url} />
              </span>
            )}
          </DragOverlay>,
          document.body
        )}
      </DndContext>

      {!disabled && (
        <p role="status" className="text-sm text-gray-500">
          {picked
            ? '옮길 옵션을 눌러 주세요.'
            : told ||
              '가운데를 기준으로 정사각형으로 잘라요. 넣은 뒤 표에서 다시 자를 수 있어요.'}
        </p>
      )}
    </div>
  );
}
