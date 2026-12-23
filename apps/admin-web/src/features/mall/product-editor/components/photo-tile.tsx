'use client';

import type { PointerEvent, ReactNode } from 'react';
import { useDraggable, useDroppable } from '@dnd-kit/core';
import { cn } from '@/lib/utils/ui';
import type { ChosenPhoto } from '../lib/use-photo-batch';

export type Shift = { x: number; y: number };

type TileProps = {
  name: string;
  spotId: string;
  item?: ChosenPhoto;
  savedUrl?: string | null;
  picked: boolean;
  over: boolean;
  shift: Shift | null;
  disabled: boolean;
  onPress: () => void;
  onBroken: (photoId: string) => void;
  children?: ReactNode;
};

const IMAGE_CLASS = 'block size-full object-cover';

export function PhotoImage({
  src,
  onError,
}: {
  src: string;
  onError?: () => void;
}) {
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={src}
      alt=""
      draggable={false}
      decoding="async"
      className={IMAGE_CLASS}
      onError={onError}
    />
  );
}

export function PhotoTile({
  name,
  spotId,
  item,
  savedUrl,
  picked,
  over,
  shift,
  disabled,
  onPress,
  onBroken,
  children,
}: TileProps) {
  const { listeners, setNodeRef, isDragging } = useDraggable({
    id: item?.id ?? `empty-${spotId}`,
    disabled: disabled || !item,
  });
  const url = item?.url ?? savedUrl;

  function handlePointerDown(event: PointerEvent<HTMLButtonElement>) {
    if (event.pointerType !== 'touch') {
      listeners?.onPointerDown(event);
    }
  }

  return (
    <button
      type="button"
      aria-label={`${name}, ${item ? item.file.name.normalize('NFC') : savedUrl ? '지금 사진' : '사진 없음'}`}
      aria-pressed={picked}
      aria-disabled={disabled}
      className={cn(
        'block w-full rounded-lg p-1 text-center outline-2 outline-transparent select-none focus-visible:outline-[#1c84c6]',
        !disabled && 'cursor-pointer hover:bg-gray-100',
        !disabled && item && 'cursor-grab',
        (picked || over) && 'bg-[#f1f7fb] outline-[#1c84c6]'
      )}
      onPointerDown={handlePointerDown}
      onClick={() => !disabled && onPress()}
    >
      <span
        ref={setNodeRef}
        data-photo-spot={spotId}
        style={{
          transform: shift
            ? `translate(${shift.x}px, ${shift.y}px)`
            : undefined,
        }}
        className={cn(
          'grid aspect-square place-items-center overflow-hidden rounded-md border bg-white text-sm text-gray-500',
          !url && 'border-dashed border-gray-400',
          isDragging && 'opacity-35',
          shift &&
            'relative z-10 transition-transform duration-200 ease-[cubic-bezier(.2,.8,.2,1)] motion-reduce:transition-none'
        )}
      >
        {url ? (
          <PhotoImage
            src={url}
            onError={item ? () => onBroken(item.id) : undefined}
          />
        ) : (
          '사진 없음'
        )}
      </span>
      <span className="mt-1 block text-[13px] leading-snug font-semibold break-words">
        {name}
      </span>
      {children}
    </button>
  );
}

export function PhotoSlot(props: TileProps) {
  const { setNodeRef } = useDroppable({
    id: props.spotId,
    disabled: props.disabled,
  });

  return (
    <li ref={setNodeRef} data-photo-slot={props.spotId}>
      <PhotoTile {...props} />
    </li>
  );
}
