'use client';

import {
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import {
  DndContext,
  DragOverlay,
  KeyboardCode,
  useDroppable,
  type DragEndEvent,
  type DragMoveEvent,
} from '@dnd-kit/core';
import { Button } from '@/components/ui/button';
import { resolvePublicFileUrl } from '@/lib/utils/file-url';
import { cn } from '@/lib/utils/ui';
import type { ProductOptionValueFormRow } from '../../products-detail/components/options/product-options-model';
import {
  DRAG_INSTRUCTIONS,
  DRAG_MEASURING,
  DROP_ANIMATION,
  LIFTED_CLASS,
  MOVE_EASING,
  MOVE_MS,
  describeDrag,
  prefersReducedMotion,
  readDropTarget,
  useDragSensors,
} from '../lib/drag-motion';
import { TRAY_ID, detectSpot, stepThroughSpots } from '../lib/photo-spots';
import type { PhotoBatch } from '../lib/use-photo-batch';
import { PhotoImage, PhotoSlot, PhotoTile } from './photo-tile';

const KEYBOARD = {
  coordinateGetter: stepThroughSpots,
  keyboardCodes: {
    start: [KeyboardCode.Space],
    cancel: [KeyboardCode.Esc],
    end: [KeyboardCode.Space, KeyboardCode.Enter],
  },
};

type Spot = { left: number; top: number; width: number; height: number };

type Way = { spot: Spot; shift: { x: number; y: number } };

type Over = { id: string; way: Way | null };

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), Math.max(min, max));
}

function DisplacedPhoto({
  url,
  way: { spot, shift },
}: {
  url: string;
  way: Way;
}) {
  const style: CSSProperties & Record<`--${string}`, string> = {
    position: 'fixed',
    left: `${spot.left}px`,
    top: `${spot.top}px`,
    width: `${spot.width}px`,
    height: `${spot.height}px`,
    transitionDuration: `${MOVE_MS}ms`,
    transitionTimingFunction: MOVE_EASING,
    '--shift-x': `${shift.x}px`,
    '--shift-y': `${shift.y}px`,
  };

  return (
    <div
      aria-hidden
      data-photo-displaced
      style={style}
      className="pointer-events-none z-[60] translate-x-(--shift-x) translate-y-(--shift-y) overflow-hidden rounded-md border bg-white transition-[translate] motion-reduce:transition-none starting:translate-x-0 starting:translate-y-0"
    >
      <PhotoImage src={url} />
    </div>
  );
}

function Tray({ over, children }: { over: boolean; children: ReactNode }) {
  const { setNodeRef } = useDroppable({ id: TRAY_ID });

  return (
    <section
      ref={setNodeRef}
      data-photo-tray
      aria-label="아직 안 넣은 사진"
      className={cn(
        'flex shrink-0 flex-col gap-2.5 rounded-lg bg-gray-100 p-3 outline-2 outline-transparent',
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
  const focusNext = useRef<string | null>(null);
  const trayListRef = useRef<HTMLUListElement>(null);
  const sensors = useDragSensors(KEYBOARD);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [over, setOver] = useState<Over | null>(null);
  const [isMotionReduced, setIsMotionReduced] = useState(false);
  const [told, setTold] = useState('');
  const disabled = progress !== null;
  const itemByValue = new Map(items.map((item) => [item.valueId, item]));
  const loose = items.filter((item) => item.valueId === null);
  const picked = items.find((item) => item.id === pickedId);
  const active = items.find((item) => item.id === activeId);
  const displaced = over?.way ? itemByValue.get(over.id) : undefined;
  const emptyIds = values
    .filter((value) => !value.imageFileId && !itemByValue.has(value.clientId))
    .map((value) => value.clientId);

  useLayoutEffect(() => {
    const photoId = focusNext.current;

    if (photoId) {
      focusNext.current = null;
      rootRef.current
        ?.querySelector<HTMLElement>(`[data-photo-tile="${photoId}"]`)
        ?.focus();
    }
  });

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

  function findSpot(spotId: string): HTMLElement | undefined {
    return [
      ...(rootRef.current?.querySelectorAll<HTMLElement>('[data-photo-spot]') ??
        []),
    ].find((spot) => spot.dataset.photoSpot === spotId);
  }

  function readWay(targetId: string, sourceId: string): Way | null {
    const source = findSpot(sourceId);
    const target = findSpot(targetId)?.getBoundingClientRect();
    const from = source?.getBoundingClientRect();
    const list = source?.closest('ul')?.getBoundingClientRect();

    if (!target || !from || !list) {
      return null;
    }

    const { left, top, width, height } = target;
    const x = clamp(from.left, list.left, list.right - width);
    const y = clamp(from.top, list.top, list.bottom - height);

    return {
      spot: { left, top, width, height },
      shift: { x: x - left, y: y - top },
    };
  }

  function handleDragMove({ active: dragged, collisions }: DragMoveEvent) {
    const next = readDropTarget(collisions)?.id ?? null;
    const source = items.find((item) => item.id === dragged.id);

    if (!source || next === null || next === (source.valueId ?? TRAY_ID)) {
      setOver(null);

      return;
    }

    const latest: Over = {
      id: next,
      way: itemByValue.has(next)
        ? readWay(next, source.valueId ?? source.id)
        : null,
    };

    setOver((current) =>
      JSON.stringify(current) === JSON.stringify(latest) ? current : latest
    );
  }

  function stopDragging() {
    setActiveId(null);
    setOver(null);
    onDraggingChange(false);
  }

  function handleDragEnd({
    active: dragged,
    collisions,
    activatorEvent,
  }: DragEndEvent) {
    const target = readDropTarget(collisions);
    stopDragging();

    if (activatorEvent instanceof window.KeyboardEvent) {
      focusNext.current = `${dragged.id}`;
    }

    if (target) {
      move(`${dragged.id}`, target.id === TRAY_ID ? null : target.id);
    }
  }

  function noteOf(value: ProductOptionValueFormRow): ReactNode {
    const item = itemByValue.get(value.clientId);

    const before = item && resolvePublicFileUrl(value.imageFileId);

    return (
      <>
        {item?.failed && (
          <span className="block text-[13px] text-destructive">
            올리지 못했어요
          </span>
        )}
        {before && (
          <span className="mt-1 flex items-center gap-1.5 text-left text-[13px] leading-snug text-gray-500">
            <span className="size-8 shrink-0 overflow-hidden rounded border bg-white">
              <PhotoImage src={before} />
            </span>
            새 사진으로 바뀌어요
          </span>
        )}
      </>
    );
  }

  return (
    <div
      ref={rootRef}
      className="-mx-1 flex min-h-0 min-w-0 flex-col gap-3 overflow-y-auto px-1 py-0.5"
    >
      <DndContext
        sensors={sensors}
        collisionDetection={detectSpot}
        measuring={DRAG_MEASURING}
        accessibility={{
          announcements: describeDrag(nameOf),
          screenReaderInstructions: DRAG_INSTRUCTIONS,
        }}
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
                    away={false}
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
          <div className="shrink-0 rounded-lg border px-3 py-2.5 text-sm">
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
          className="grid shrink-0 max-h-[max(140px,calc(100vh-520px))] grid-cols-[repeat(auto-fill,minmax(88px,1fr))] gap-2.5 overflow-y-auto p-1"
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
                away={isOver && displaced !== undefined}
                disabled={disabled}
                onPress={() => pressSlot(value.clientId)}
                onBroken={onBroken}
              >
                {noteOf(value)}
              </PhotoSlot>
            );
          })}
        </ul>

        {over?.way &&
          displaced &&
          createPortal(
            <DisplacedPhoto key={over.id} url={displaced.url} way={over.way} />,
            document.body
          )}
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
